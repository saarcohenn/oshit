import { describe, expect, it } from 'vitest'
import type { AppState, OshProposal, OshSnapshot, OshTurn, Transaction } from '../types'
import { findMerchant, resolveProposal, undoOf } from './proposals'
import { EMPTY_STATE } from './storage'
import { mergeTurn } from './useOsh'

let n = 0
const tx = (merchant: string, over: Partial<Transaction> = {}): Transaction => ({
  id: `t${n++}`,
  card: 'ויזה 1234',
  merchant,
  merchantKey: merchant.toLowerCase(),
  date: '2026-11-05',
  chargeDate: '2026-12-10',
  amount: 100,
  originalAmount: 100,
  currency: 'ILS',
  kind: 'רגילה',
  installment: null,
  category: 'other',
  necessity: 'optional',
  source: 'test',
  ...over,
})

const state = (over: Partial<AppState> = {}): AppState => ({
  ...EMPTY_STATE,
  categories: [
    { id: 'furniture', name: 'ריהוט ובית', emoji: '🛋️', color: '#888888', necessity: 'semi', keywords: [], sortOrder: 0 },
    { id: 'dining', name: 'מסעדות', emoji: '🍽️', color: '#888888', necessity: 'optional', keywords: [], sortOrder: 1 },
  ],
  ...over,
})

describe('findMerchant', () => {
  const list = [tx('בורגר הפינה'), tx('שופרסל דיל'), tx('שופרסל אונליין'), tx('רמי לוי', { bankName: 'רמי לוי שיווק ה' })]

  it('מוצא שם זהה, גם בלי גרשיים ובאותיות גדולות', () => {
    expect(findMerchant('"בורגר הפינה"', list)).toMatchObject({ merchant: 'בורגר הפינה' })
    expect(findMerchant('NETFLIX', [tx('Netflix')])).toMatchObject({ merchantKey: 'netflix' })
  })

  it('מוצא גם שם חלקי, כשיש רק אחד כזה', () => {
    expect(findMerchant('בורגר', list)).toMatchObject({ merchant: 'בורגר הפינה' })
    expect(findMerchant('רמי לוי שיווק השקמה', list)).toMatchObject({ merchant: 'רמי לוי' })
  })

  it('לא מנחש בין כמה בתי עסק, ולא ממציא אחד שאינו קיים', () => {
    expect(findMerchant('שופרסל', list)).toBe('many')
    expect(findMerchant('איקאה', list)).toBe('none')
  })
})

describe('resolveProposal', () => {
  const resolve = (p: OshProposal, s = state(), list: Transaction[] = []) => resolveProposal(p, s, list)

  it('הקשר נכנס עם המזהה של הקטגוריה ולא עם השם שלה', () => {
    const result = resolve({
      type: 'context_note', status: 'open', text: 'קנינו ספה', effect: 'one_time',
      category: 'ריהוט ובית', merchant: null, fromMonth: '2026-12', toMonth: '2027-01', amount: 6000,
    })
    const next = result.apply!(state())
    expect(next.contextNotes).toHaveLength(1)
    expect(next.contextNotes[0]).toMatchObject({
      text: 'קנינו ספה', effect: 'one_time', category: 'furniture', fromMonth: '2026-12', toMonth: '2027-01', amount: 6000, source: 'chat',
    })
  })

  it('תדירות של בית עסק נכנסת לכלל הקיים שלו, בלי לאבד את השאר', () => {
    const s = state({ merchantRules: [{ merchantKey: 'בורגר הפינה', alias: 'הפינה' }] })
    const result = resolve({ type: 'merchant_frequency', status: 'open', merchant: 'בורגר הפינה', frequency: 'oneoff' }, s, [tx('בורגר הפינה')])
    expect(result.apply!(s).merchantRules).toEqual([{ merchantKey: 'בורגר הפינה', alias: 'הפינה', frequency: 'oneoff' }])
  })

  it('בית עסק וקטגוריה שלא נמצאו: אין מה להוסיף, ויש הסבר', () => {
    expect(resolve({ type: 'merchant_frequency', status: 'open', merchant: 'איקאה', frequency: 'oneoff' })).toEqual({ apply: null, problem: 'merchant' })
    expect(resolve({ type: 'budget', status: 'open', category: 'טיולים', amount: 500 })).toEqual({ apply: null, problem: 'category' })
  })

  it('יעד באותו שם מתעדכן במקום להיכפל', () => {
    const s = state({ goals: [{ id: 'g1', name: 'סלון', emoji: '🛋️', targetAmount: 5000, paidManual: 700, targetMonth: '2027-02' }] })
    const result = resolve({ type: 'goal', status: 'open', name: 'סלון', amount: 12000, emoji: '🔨', month: null }, s)
    expect(result.updates).toBe(true)
    expect(result.apply!(s).goals).toEqual([
      { id: 'g1', name: 'סלון', emoji: '🛋️', targetAmount: 12000, paidManual: 700, targetMonth: '2027-02' },
    ])
    const fresh = resolve({ type: 'goal', status: 'open', name: 'ספה', amount: 6000, emoji: '🛋️', month: '2027-01' })
    expect(fresh.updates).toBe(false)
    expect(fresh.apply!(state()).goals[0]).toMatchObject({ name: 'ספה', targetAmount: 6000, targetMonth: '2027-01', paidManual: 0 })
  })

  it('יעד שכבר הושג נשאר בהיסטוריה, ויעד חדש באותו שם מתחיל מאפס', () => {
    const past = { id: 'g', name: 'חופשה', emoji: '🏖️', targetAmount: 9000, paidManual: 9000, done: true }
    const s = state({ goals: [past] })
    const result = resolve({ type: 'goal', status: 'open', name: 'חופשה', emoji: '🏖️', amount: 12000, month: '2027-07' }, s)
    expect(result.updates).toBe(false)
    expect(result.apply!(s).goals).toMatchObject([{ name: 'חופשה', targetAmount: 12000, paidManual: 0 }, past])
  })

  it('הכנסה חד-פעמית מתעדכנת רק באותו חודש', () => {
    const june = { id: 'i', name: 'בונוס', amount: 5000, kind: 'oneoff' as const, month: '2026-06' }
    const s = state({ incomes: [june] })
    const bonus = (month: string) => resolve({ type: 'income', status: 'open', name: 'בונוס', amount: 8000, kind: 'oneoff', month }, s)
    expect(bonus('2026-12').updates).toBe(false)
    expect(bonus('2026-12').apply!(s).incomes).toMatchObject([{ amount: 8000, month: '2026-12' }, june])
    expect(bonus('2026-06').updates).toBe(true)
    expect(bonus('2026-06').apply!(s).incomes).toEqual([{ ...june, amount: 8000 }])
  })

  it('אירוע על בית עסק שלא נמצא לא חל על כל הקטגוריה, ואפשר רק לערוך אותו', () => {
    const note = (effect: 'one_time' | 'info', merchant: string) =>
      resolve(
        { type: 'context_note', status: 'open', text: 'קנינו ספה', effect, category: 'ריהוט ובית', merchant, fromMonth: '2026-12', toMonth: null, amount: null },
        state(),
        [tx('שופרסל דיל'), tx('שופרסל אונליין')],
      )
    expect(note('one_time', 'איקאה')).toMatchObject({ apply: null, problem: 'merchant', note: { text: 'קנינו ספה', category: 'furniture' } })
    expect(note('one_time', 'שופרסל')).toMatchObject({ apply: null, problem: 'merchants' })
    // עובדה כללית לא מוציאה כלום מהממוצעים, ולכן אין סיבה לעכב אותה
    expect(note('info', 'איקאה').apply).not.toBeNull()
  })

  it('תקציב מחליף את הקודם של אותה קטגוריה', () => {
    const s = state({ budgets: [{ category: 'dining', limit: 900 }, { category: 'furniture', limit: 300 }] })
    const result = resolve({ type: 'budget', status: 'open', category: 'מסעדות', amount: 600 }, s)
    expect(result.apply!(s).budgets).toEqual([{ category: 'furniture', limit: 300 }, { category: 'dining', limit: 600 }])
  })
})

describe('undoOf', () => {
  const add = (s: AppState, p: OshProposal, list: Transaction[] = []) => {
    const after = resolveProposal(p, s, list).apply!(s)
    return { after, undo: undoOf(s, after) }
  }

  it('מה שנוצר נמחק, ומה שנוסף אחריו נשאר', () => {
    const { after, undo } = add(state(), {
      type: 'context_note', status: 'open', text: 'קנינו ספה', effect: 'one_time', category: null, merchant: null, fromMonth: null, toMonth: null, amount: null,
    })
    const later = { ...after.contextNotes[0], id: 'later', text: 'חתונה' }
    expect(undo({ ...after, contextNotes: [...after.contextNotes, later] }).contextNotes).toEqual([later])
    expect(undo(after)).toEqual(state())
  })

  it('יעד שהתעדכן חוזר לסכום הקודם, בלי לגעת במה ששולם מאז', () => {
    const goal = { id: 'g1', name: 'סלון', emoji: '🛋️', targetAmount: 5000, paidManual: 700 }
    const { after, undo } = add(state({ goals: [goal] }), { type: 'goal', status: 'open', name: 'סלון', amount: 9000, emoji: '🔨', month: '2027-01' })
    expect(after.goals[0]).toMatchObject({ targetAmount: 9000, targetMonth: '2027-01' })
    expect(undo({ ...after, goals: [{ ...after.goals[0], paidManual: 900 }] }).goals).toEqual([{ ...goal, paidManual: 900 }])
  })

  it('תקציב ותדירות: הערך הקודם חוזר, ומה שלא היה נמחק', () => {
    const was = state({ budgets: [{ category: 'dining', limit: 900 }] })
    const budget = add(was, { type: 'budget', status: 'open', category: 'מסעדות', amount: 600 })
    expect(budget.undo(budget.after).budgets).toEqual(was.budgets)

    const burger = tx('בורגר הפינה')
    const often = add(state({ transactions: [burger] }), { type: 'merchant_frequency', status: 'open', merchant: 'בורגר הפינה', frequency: 'oneoff' }, [burger])
    expect(often.after.merchantRules).toHaveLength(1)
    expect(often.undo(often.after).merchantRules).toEqual([])
    // שם שניתן לבית העסק אחרי ההוספה אינו חלק ממנה
    const renamed = { ...often.after, merchantRules: [{ ...often.after.merchantRules[0], alias: 'הפינה' }] }
    expect(often.undo(renamed).merchantRules).toEqual([{ merchantKey: burger.merchantKey, alias: 'הפינה' }])
  })
})

describe('mergeTurn', () => {
  const turn = (over: Partial<OshTurn>): OshTurn => ({
    id: 'a', kind: 'chat', lang: 'he', prompt: 'שאלה', status: 'waiting', reply: null, data: null, error: null,
    createdAt: '2026-12-13T10:00:00.000Z', finishedAt: null, costUsd: null, model: null, ...over,
  })
  const empty: OshSnapshot = {
    configured: true, seenAt: null, sharePlan: false, budget: { budgetUsd: null, spentUsd: 0 }, turns: [], savings: { latest: null, done: null },
  }

  it('תשובה שהגיעה לפני אישור השליחה לא חוזרת אחורה', () => {
    const answered = mergeTurn(empty, turn({ status: 'done', reply: 'תשובה' }))
    expect(mergeTurn(answered, turn({ status: 'waiting' })).turns).toEqual(answered.turns)
    // אישור של הצעה מגיע כאותה הודעה עם אותו מצב, ולכן הוא כן מתקבל
    expect(mergeTurn(answered, turn({ status: 'done', reply: 'מעודכן' })).turns[0].reply).toBe('מעודכן')
  })

  it('הצעות קודמות נשארות על המסך עד שמגיעות חדשות', () => {
    const first = mergeTurn(empty, turn({ id: 's1', kind: 'savings', status: 'done', data: { ideas: [] } }))
    const asked = mergeTurn(first, turn({ id: 's2', kind: 'savings', createdAt: '2026-12-13T11:00:00.000Z' }))
    expect(asked.savings.latest?.id).toBe('s2')
    expect(asked.savings.done?.id).toBe('s1')
  })
})
