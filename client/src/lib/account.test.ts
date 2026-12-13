import { describe, expect, it } from 'vitest'
import type { AccountMovement } from '../types'
import { accountCharges } from './account'

let next = 0
/** תנועת חשבון מומצאת */
function mv(date: string, description: string, amount: number, patch: Partial<AccountMovement> = {}): AccountMovement {
  return {
    id: `a${next++}`,
    date,
    valueDate: date,
    description,
    amount,
    balance: null,
    reference: String(next),
    channel: '',
    kind: amount > 0 ? 'income' : 'expense',
    pending: false,
    importedAt: '2026-12-01T00:00:00Z',
    sourceFile: 'account.xlsx',
    ...patch,
  }
}

/** הקובץ מכסה את ספטמבר עד נובמבר מקצה לקצה */
const span = [mv('2026-09-01', 'זיכוי', 1), mv('2026-11-30', 'זיכוי', 1)]
const monthly = (description: string, day: string, amounts: number[], patch: Partial<AccountMovement> = {}) =>
  amounts.map((amount, i) => mv(`2026-${['09', '10', '11'][i]}-${day}`, description, amount, patch))

describe('חיובים שיורדים ישירות מהחשבון', () => {
  it('שכירות והלוואה שחוזרות כל חודש מופיעות, מהגדולה לקטנה', () => {
    const charges = accountCharges([
      ...span,
      ...monthly('הלוואה לדוגמה', '10', [-1200, -1200, -1200]),
      ...monthly('שכירות', '01', [-5000, -5000, -5200]),
    ])
    expect(charges.map((c) => [c.name, c.monthly])).toEqual([['שכירות', 5000], ['הלוואה לדוגמה', 1200]])
    expect(charges[0]).toMatchObject({ lastDate: '2026-11-01' })
    expect(charges[0].movements).toHaveLength(3)
  })

  it('שני חיובים באותו חודש הם התחייבות חודשית אחת', () => {
    const rows = [...monthly('הלוואה לדוגמה', '05', [-800, -800, -800]), ...monthly('הלוואה לדוגמה', '20', [-300, -300, -300])]
    expect(accountCharges([...span, ...rows])).toMatchObject([{ monthly: 1100 }])
  })

  it('חיוב הכרטיס, העברה לחיסכון ומשיכת מזומן אינם חיוב קבוע', () => {
    const rows = [
      ...monthly('חיוב לכרטיס ויזה 0000', '10', [-8000, -7900, -8100], { kind: 'card_settlement' }),
      ...monthly('הפקדה לחיסכון', '12', [-1500, -1500, -1500], { kind: 'investment' }),
      ...monthly('העברה לחשבון נוסף', '14', [-700, -700, -700], { kind: 'transfer' }),
      ...monthly('משיכת מזומן', '15', [-400, -400, -400], { kind: 'cash' }),
      ...monthly('שיק', '16', [-900, -900, -900], { kind: 'cheque' }),
    ]
    expect(accountCharges([...span, ...rows])).toEqual([])
  })

  it('תשלום שקרה פעם אחת, או שסומן כחד-פעמי, לא נספר', () => {
    const rows = [mv('2026-10-03', 'מוביל', -2500), ...monthly('קבלן', '08', [-3000, -3000, -3000], { oneOff: true })]
    expect(accountCharges([...span, ...rows])).toEqual([])
  })

  it('שכירות שהסתיימה לא מופיעה בחודשים הבאים', () => {
    const rows = [mv('2026-08-01', 'זיכוי', 1), ...[8, 9, 10].map((m) => mv(`2026-${String(m).padStart(2, '0')}-02`, 'שכירות', -5000))]
    expect(accountCharges([...span, ...rows])).toEqual([])
  })

  it('פעמיים מספיקות רק ברצף ובאותו סכום', () => {
    const twice = (first: string, a: number, b: number) => [
      mv(`2026-${first}-05`, 'ועד בית', -a),
      mv('2026-11-05', 'ועד בית', -b),
    ]
    expect(accountCharges([...span, ...twice('10', 250, 250)])).toMatchObject([{ monthly: 250 }])
    expect(accountCharges([...span, ...twice('10', 250, 900)])).toEqual([])
    // ספטמבר ונובמבר, בלי אוקטובר
    expect(accountCharges([...span, ...twice('09', 250, 250)])).toEqual([])
  })
})

describe('חיובים מהחשבון שלא מגיעים כל חודש', () => {
  /** הקובץ מכסה שנתיים, עם תנועה בכל חודש כמו בחשבון אמיתי */
  const years = Array.from({ length: 24 }, (_, i) => {
    const month = `${2025 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`
    return [mv(`${month}-01`, 'זיכוי', 1), mv(`${month}-28`, 'זיכוי', 1)]
  }).flat()
  const on = (description: string, dates: string[], amounts: number[]) =>
    dates.map((date, i) => mv(date, description, -(amounts[i] ?? amounts[0])))

  it('פעם בחודשיים: העלות בחודש היא חצי, גם כשהשם נכתב בשתי דרכים', () => {
    const rows = [
      ...on('עירית אלון מיסים', ['2026-02-03', '2026-04-02'], [900]),
      ...on('עיריית אלון ארנונה', ['2026-06-04', '2026-08-03', '2026-10-05', '2026-12-03'], [900]),
    ]
    expect(accountCharges([...years, ...rows])).toMatchObject([
      { name: 'עיריית אלון ארנונה', frequency: 'bimonthly', amount: 900, monthly: 450, months: ['2026-02', '2026-04', '2026-06', '2026-08', '2026-10', '2026-12'] },
    ])
  })

  it('רבעוני, ושנתי שחזר פעם אחת באותו סכום', () => {
    const rows = [
      ...on('ועד בית', ['2026-03-10', '2026-06-10', '2026-09-10', '2026-12-10'], [600]),
      ...on('ביטוח דירה', ['2025-11-05', '2026-11-06'], [1200, 1260]),
    ]
    expect(accountCharges([...years, ...rows]).map((c) => [c.name, c.frequency, c.monthly])).toEqual([
      ['ועד בית', 'quarterly', 200],
      ['ביטוח דירה', 'yearly', 102.5],
    ])
  })

  it('שלוש העברות בסכומים שונים במרווח שווה עדיין אינן חיוב קבוע, וארבע כן', () => {
    const dates = ['2026-05-10', '2026-07-12', '2026-09-10', '2026-11-11']
    const amounts = [410, 620, 480, 530]
    expect(accountCharges([...years, ...on('חברת החשמל', dates.slice(1), amounts)])).toEqual([])
    expect(accountCharges([...years, ...on('חברת החשמל', dates, amounts)])).toMatchObject([{ frequency: 'bimonthly' }])
  })

  it('מה שהפסיק להגיע לא מוצג', () => {
    expect(accountCharges([...years, ...on('חוג', ['2025-02-03', '2025-04-02', '2025-06-04', '2025-08-03'], [300])])).toEqual([])
  })

  it('הלוואה חודשית שהקבצים שלה חסרים לסירוגין אינה דו-חודשית', () => {
    const rows = ['2026-06', '2026-08', '2026-10', '2026-12'].flatMap((month, i) => [
      mv(`${month}-10`, 'הלוואה לדוגמה', -1200, { sourceFile: `${i}.xlsx` }),
      mv(`${month}-14`, 'זיכוי', 1, { sourceFile: `${i}.xlsx` }),
    ])
    expect(accountCharges(rows)).toEqual([])
  })
})
