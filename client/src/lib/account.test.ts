import { describe, expect, it } from 'vitest'
import type { AccountMovement, Transaction } from '../types'
import { accountCharges, typedTwice } from './account'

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

describe('אותו תיאור על כמה חשבונות', () => {
  it('העברות לאנשים שונים בסכומים שונים אינן חיוב קבוע', () => {
    const to = (numbers: string[]) => [
      mv('2026-09-07', `העברה לחשבון ${numbers[0]}`, -900),
      mv('2026-10-11', `העברה לחשבון ${numbers[1]}`, -2500),
      mv('2026-11-20', `העברה לחשבון ${numbers[2]}`, -400),
    ]
    expect(accountCharges([...span, ...to(['12-345-67', '10-222-33', '20-111-44'])])).toEqual([])
    // גם כשהבנק לא כותב למי: הסכומים שונים, ולכן אלה לא אותו דבר
    expect(accountCharges([...span, ...monthly('העברה ב BIT', '12', [-120, -480, -60])])).toEqual([])
    // אותו סכום בכל חודש הוא התחייבות, גם כשהיא יוצאת בהעברה
    expect(accountCharges([...span, ...monthly('העברה לחשבון 12-345-67', '02', [-5200, -5200, -5200])])).toMatchObject([{ monthly: 5200 }])
  })

  it('ביטוח הוא לא ביט: חיוב שהסכום שלו זז נשאר קבוע', () => {
    expect(accountCharges([...span, ...monthly('ביטוח לדוגמה', '12', [-300, -420, -350])])).toMatchObject([{ monthly: 350 }])
  })

  it('שתי הלוואות באותו תיאור: כשאחת נגמרת, נשארת רק השנייה', () => {
    const loan = (n: string, amount: number, months: string[]) => months.map((m) => mv(`2026-${m}-05`, `החזר הלוואה ${n}`, -amount))
    const both = [...loan('1234567', 1200, ['09', '10']), ...loan('7654321', 800, ['09', '10', '11'])]
    expect(accountCharges([mv('2026-08-01', 'זיכוי', 1), ...span, ...loan('1234567', 1200, ['08']), ...loan('7654321', 800, ['08']), ...both])).toMatchObject([
      { name: 'החזר הלוואה 7654321', monthly: 800 },
    ])
  })

  it('חיוב שהסכום וגם האסמכתא שלו משתנים נשאר חיוב אחד', () => {
    const rows = [120, 180, 150].map((amount, i) => mv(`2026-${['09', '10', '11'][i]}-08`, `ספק סלולר ${1111111 * (i + 1)}`, -amount))
    expect(accountCharges([...span, ...rows])).toMatchObject([{ monthly: 150 }])
  })
})

describe('קובץ שנגמר רגע לפני החיוב', () => {
  it('שכירות שיורדת ב-30 לא נעלמת מקובץ שיוצא ב-26', () => {
    const rows = [mv('2026-08-01', 'זיכוי', 1), ...['08', '09', '10'].map((m) => mv(`2026-${m}-30`, 'שכירות', -5200)), mv('2026-11-26', 'זיכוי', 1)]
    expect(accountCharges(rows)).toMatchObject([{ monthly: 5200 }])
    // אחרי שהמועד עבר, היא באמת הפסיקה
    expect(accountCharges([...rows, mv('2026-12-31', 'זיכוי', 1)])).toEqual([])
  })
})

describe('תשלום שהוקלד ביד ונמצא גם בבנק', () => {
  const typed = (merchantKey: string, months: string[], amount: number, patch: Partial<Transaction> = {}) =>
    months.map((m) => ({ id: `t${next++}`, merchantKey, date: `2026-${m}-01`, chargeDate: `2026-${m}-01`, amount, manual: true, ...patch }) as Transaction)
  const rows = [...span, ...monthly('הוראת קבע שכר דירה', '02', [-5200, -5200, -5200])]
  const charges = accountCharges(rows)
  const twice = (list: Transaction[]) => [...typedTwice(charges, rows, list).keys()]

  it('אותו חיוב, גם כשההקלדה הפסיקה באמצע', () => {
    expect(twice(typed('שכר דירה', ['09', '10', '11'], 5200))).toEqual(['שכר דירה'])
    expect(twice(typed('שכר דירה', ['07', '08', '09'], 5200))).toEqual(['שכר דירה'])
  })

  it('סכום אחר, חודש שהבנק לא מכסה ותשלום בכרטיס הם לא אותו חיוב', () => {
    expect(twice(typed('שכר דירה', ['09', '10', '11'], 3000))).toEqual([])
    expect(twice(typed('שכר דירה', ['07', '08'], 5200))).toEqual([])
    expect(twice([...typed('חוג', ['09'], 5200), ...typed('חוג', ['10', '11'], 5200, { manual: undefined })])).toEqual([])
  })

  it('סכום שזהה במקרה בחודש אחד לא מסתיר תשלום אחר', () => {
    expect(twice([...typed('מטפלת', ['09'], 5200), ...typed('מטפלת', ['10', '11', '11'], 3100)])).toEqual([])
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
