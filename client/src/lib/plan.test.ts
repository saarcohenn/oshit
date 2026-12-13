import { describe, expect, it } from 'vitest'
import type { Goal, Transaction } from '../types'
import { goalProgress, goalsMonthlyNeeded } from './plan'

const goal = (id: string, patch: Partial<Goal> = {}): Goal => ({
  id, name: id, emoji: '🎁', targetAmount: 6000, paidManual: 0, ...patch,
})
const tx = (id: string, amount: number, category = 'travel') => ({ id, amount, category }) as Transaction

describe('כמה צריך להפריש בחודש', () => {
  it('סוכם את היעדים שיש להם מועד, ומדלג על יעד בלי מועד ועל יעד שנסגר', () => {
    const goals = [
      goal('טיול', { targetMonth: '2027-02' }),
      goal('מחשב', { targetAmount: 3000, targetDate: '2027-01-15' }),
      goal('מתישהו'),
      goal('סגור', { targetMonth: '2027-02', done: true }),
    ]
    // דצמבר עד פברואר הם שלושה חודשים, ודצמבר עד ינואר שניים
    expect(goalsMonthlyNeeded(goals, [], {}, '2026-12')).toBe(2000 + 1500)
  })

  it('מה שכבר שולם מקטין את ההפרשה, גם כשהוא הגיע מעסקאות', () => {
    const trip = goal('טיול', { targetMonth: '2027-02', paidManual: 600, linkedCategory: 'travel' })
    const rows = [tx('t1', 900), tx('t2', 1500, 'shopping'), tx('t3', 3000)]
    // t3 בקטגוריה של הטיול, אבל שויכה ידנית ליעד אחר
    const annotations = { t2: { goalId: 'טיול' }, t3: { goalId: 'אחר' } }
    expect(goalsMonthlyNeeded([trip], rows, annotations, '2026-12')).toBe(1000)
  })

  it('יעד שהמועד שלו עבר דורש את כל היתרה, ומסומן באיחור', () => {
    const late = goal('מקרר', { targetMonth: '2026-10', targetAmount: 2500 })
    expect(goalProgress(late, [], {}, '2026-12')).toMatchObject({ overdue: true, monthlyNeeded: 2500 })
  })
})
