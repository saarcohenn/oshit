import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { setLang } from './i18n'
import type { SavingIdea } from './savings'
import { ideaReason, ideaTitle, monthsSpan } from './savingsText'

const tx = { id: 't1', amount: 54.9, date: '2026-11-05' } as SavingIdea['evidence'][number]
const idea = (kind: SavingIdea['kind'], facts: SavingIdea['facts'], evidence = [tx, tx, tx]): SavingIdea => ({
  key: `${kind}:x`, kind, name: 'בית קפה', emoji: '☕', category: 'dining',
  monthlyCost: 300, monthlySaving: 100, yearlySaving: 1200, evidence, facts,
})

const IDEAS: SavingIdea[] = [
  idea('cancel', { basis: 'user', frequency: 'bimonthly', steady: true }),
  idea('cancel', { basis: 'standing_order', frequency: 'monthly', steady: true }),
  idea('cancel', { basis: 'pattern', frequency: 'monthly', steady: true }),
  idea('cancel', { basis: 'pattern', frequency: 'monthly', steady: false }),
  idea('cancel', { basis: 'pattern', frequency: 'monthly', rise: { from: 40, to: 55, date: '2026-10-05', monthly: 15 } }),
  idea('cancel', { basis: 'pattern', frequency: 'monthly', mixed: true }),
  idea('price', { frequency: 'monthly', rise: { from: 40, to: 55, date: '2026-10-05', monthly: 15 } }),
  idea('budget', { limit: 200 }),
  idea('habit', { visits: 6, ticket: 50, cut: 2 }),
  idea('habit', { visits: 2, ticket: 150, cut: 1 }),
  idea('habit', { visits: 1, ticket: 300, cut: 0 }, [tx]),
  idea('small', { visits: 8, ticket: 20 }),
]

describe.each(['he', 'en'] as const)('הניסוח של ההצעות (%s)', (lang) => {
  beforeAll(async () => {
    // החלפת שפה נוגעת גם במסמך, ובסביבת הבדיקות אין דפדפן
    vi.stubGlobal('document', { documentElement: {} })
    await setLang(lang)
  })
  afterAll(async () => {
    await setLang('he')
    vi.unstubAllGlobals()
  })

  it('כל סוג של הצעה מקבל כותרת והסבר, בלי תבנית שלא מולאה', () => {
    for (const i of IDEAS) {
      for (const text of [ideaTitle(i), ideaReason(i)]) {
        expect(text, `${i.kind} ${JSON.stringify(i.facts)}`).toBeTruthy()
        expect(text).not.toMatch(/[{}]|undefined|NaN|null/)
      }
    }
  })

  it.runIf(lang === 'en')('באנגלית לא נשארת מילה בעברית חוץ מהשמות', () => {
    for (const i of IDEAS) {
      expect(`${ideaTitle(i)} ${ideaReason(i)}`.split(i.name).join('')).not.toMatch(/[א-ת]/)
    }
  })
})

describe('שם התקופה', () => {
  it('חודש אחד הוא השם שלו, וכמה חודשים הם טווח מהישן לחדש', () => {
    expect(monthsSpan(['2026-11'])).toBe('נובמבר 2026')
    expect(monthsSpan(['2026-11', '2026-10', '2026-09'])).toBe('ספטמבר 2026 – נובמבר 2026')
    expect(monthsSpan([])).toBe('')
  })
})
