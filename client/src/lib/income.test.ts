import { describe, expect, it } from 'vitest'
import type { AccountMovement, Income, Transaction } from '../types'
import { newNote } from './contextNotes'
import { accountCoverage, directExpenses, enteredByHand, incomeKey, NOT_IN_BANK, readIncome } from './income'

let next = 0
/** תנועת חשבון מומצאת */
function mv(date: string, description: string, amount: number, patch: Partial<AccountMovement> = {}): AccountMovement {
  return {
    id: `m${next++}`,
    date,
    valueDate: date,
    description,
    amount,
    balance: null,
    reference: String(next),
    channel: '',
    kind: /משכורת/.test(description) ? 'salary' : amount > 0 ? 'income' : 'expense',
    pending: false,
    importedAt: '2026-12-01T00:00:00Z',
    sourceFile: 'account.xlsx',
    ...patch,
  }
}

/** תנועות שמסמנות שהקובץ מכסה את הטווח מקצה לקצה */
const span = (from: string, to: string) => [mv(from, 'עמלה', -1, { kind: 'fee' }), mv(to, 'עמלה', -1, { kind: 'fee' })]

const income = (patch: Partial<Income>): Income => ({ id: `i${next++}`, name: '', amount: 0, kind: 'recurring', ...patch })

const SALARY = 'חברת דוגמה משכורת'
const book = [
  ...span('2026-09-01', '2026-11-30'),
  mv('2026-09-07', SALARY, 19000),
  mv('2026-10-07', SALARY, 19400),
  mv('2026-11-08', SALARY, 21500),
]

describe('מפתח של מקור הכנסה', () => {
  it('מתעלם ממה שמשתנה מחודש לחודש', () => {
    expect(incomeKey('העברה ממעסיק כלשהו חשבון 20-657 אימונים אוגוסט')).toBe(
      incomeKey('העברה ממעסיק כלשהו חשבון 20-657 אימונים לספטמבר'),
    )
    expect(incomeKey('קצבת ילדים 11/26')).toBe('קצבת ילדים')
  })
})

describe('אילו חודשים הקובץ מכסה', () => {
  it('חודש שהקובץ נגמר באמצעו הוא חלקי', () => {
    const c = accountCoverage(span('2026-10-01', '2026-12-05'))
    expect([...c]).toEqual([['2026-10', 'full'], ['2026-11', 'full'], ['2026-12', 'partial']])
  })

  it('שני קבצים רצופים מתאחדים, וחור ביניהם נשאר חור', () => {
    const second = span('2026-11-02', '2026-11-30').map((m) => ({ ...m, sourceFile: 'b.xlsx' }))
    expect(accountCoverage([...span('2026-10-01', '2026-10-31'), ...second]).get('2026-11')).toBe('full')
    const gap = accountCoverage([...span('2026-09-01', '2026-09-30'), ...second])
    expect(gap.has('2026-10')).toBe(false)
  })
})

describe('ההכנסה נלמדת מקובץ העו"ש', () => {
  it('כל חודש מציג את מה שנכנס בו, בלי להקליד כלום', () => {
    const b = readIncome([], book, [])
    expect([b.total('2026-09'), b.total('2026-10'), b.total('2026-11')]).toEqual([19000, 19400, 21500])
    expect(b.lines('2026-11')[0]).toMatchObject({ origin: 'bank', name: SALARY })
  })

  it('חודש שהקובץ עוד לא מכסה מציג את הצפוי, לפי שלושת החודשים האחרונים', () => {
    const b = readIncome([], book, [])
    expect(b.lines('2026-12')).toMatchObject([{ origin: 'expected', amount: 19400 }])
    expect(b.regular).toBe(19400)
  })

  it('משכורת שהוקלדה היא אותה משכורת, ולא נספרת פעמיים', () => {
    const typed = income({ name: 'משכורת', amount: 18000, owner: 'אני' })
    const b = readIncome([typed], book, [])
    expect(b.lines('2026-11')).toMatchObject([{ origin: 'bank', amount: 21500, name: 'משכורת', owner: 'אני' }])
    expect(b.total('2026-12')).toBe(19400)
  })

  it('לפני הקובץ הראשון הסכום הוא מה שהוקלד', () => {
    const b = readIncome([income({ name: 'משכורת', amount: 18000 })], book, [])
    expect(b.lines('2026-07')).toMatchObject([{ origin: 'typed', amount: 18000 }])
  })

  it('שתי משכורות מותאמות כל אחת למקור הקרוב אליה', () => {
    const rows = [...book, ...['09', '10', '11'].map((m) => mv(`2026-${m}-02`, 'עירייה משכורת', 11000))]
    const mine = income({ name: 'משכורת', amount: 19000, owner: 'א' })
    const partner = income({ name: 'משכורת', amount: 11500, owner: 'ב' })
    const b = readIncome([partner, mine], rows, [])
    expect(b.matches.get(mine.id)?.name).toBe(SALARY)
    expect(b.matches.get(partner.id)?.name).toBe('עירייה משכורת')
    expect(b.total('2026-11')).toBe(32500)
  })

  it('הכנסה שנכנסת לחשבון אחר נוספת למה שבקובץ', () => {
    const b = readIncome([income({ name: 'משכורת', amount: 12000, bankKey: NOT_IN_BANK })], book, [])
    expect(b.total('2026-11')).toBe(33500)
  })

  it('חודש מלא שהמשכורת לא הגיעה בו הוא אפס, ולא ניחוש', () => {
    const rows = [...span('2026-08-01', '2026-11-30'), ...book.filter((m) => m.kind === 'salary' && m.date < '2026-11')]
    const b = readIncome([income({ name: 'משכורת', amount: 19000 })], rows, [])
    expect(b.total('2026-11')).toBe(0)
    // ומי שהפסיק לשלם לא נספר גם קדימה
    expect(b.total('2026-12')).toBe(0)
  })

  it('משכורת שהוקדמה ל-30 בחודש שייכת לחודש הבא', () => {
    const rows = [
      ...span('2026-08-01', '2026-11-29'),
      mv('2026-08-02', SALARY, 19000),
      mv('2026-09-01', SALARY, 19000),
      mv('2026-09-30', SALARY, 19000),
      mv('2026-11-01', SALARY, 19000),
    ]
    const b = readIncome([], rows, [])
    expect(['08', '09', '10', '11'].map((m) => b.total(`2026-${m}`))).toEqual([19000, 19000, 19000, 19000])
  })

  it('זיכוי חד-פעמי נספר בחודש שלו ולא נצפה קדימה', () => {
    const b = readIncome([], [...book, mv('2026-10-20', 'החזר מס הכנסה', 3000)], [])
    expect(b.total('2026-10')).toBe(22400)
    expect(b.total('2026-12')).toBe(19400)
  })

  it('לכל סכום יש התנועות שמאחוריו, והתאריך האחרון מתעלם ממה שעוד לא בוצע', () => {
    const future = mv('2026-12-20', SALARY, 19400, { pending: true })
    const b = readIncome([], [...book, future], [])
    expect(b.sources[0].rows.get('2026-10')?.map((m) => m.date)).toEqual(['2026-10-07'])
    expect(b.until).toBe('2026-11-30')
    expect(readIncome([], [], []).until).toBeNull()
  })

  it('הכנסה חד-פעמית שהוקלדה וגם נכנסה לחשבון נספרת פעם אחת', () => {
    const typed = income({ name: 'מענק', amount: 3000, kind: 'oneoff', month: '2026-10' })
    expect(readIncome([typed], [...book, mv('2026-10-20', 'זיכוי כלשהו', 3000)], []).total('2026-10')).toBe(22400)
    expect(readIncome([typed], book, []).total('2026-10')).toBe(22400)
  })
})

describe('זיכוי שאינו הכנסה', () => {
  it('העברה בין החשבונות שלכם והלוואה לא נספרות, אבל נשארות גלויות', () => {
    const rows = [...book, mv('2026-11-12', 'העברה מישראל ישראלי העברה לח.נוסף', 1250), mv('2026-11-13', 'העמדת הלוואה', 30000)]
    const b = readIncome([], rows, [])
    expect(b.total('2026-11')).toBe(21500)
    expect(b.sources.filter((s) => s.excluded).map((s) => s.excluded).sort()).toEqual(['loan', 'own_transfer'])
  })

  it('מקור שסומן "לא הכנסה" יוצא מכל החודשים, והסימון ניתן לביטול', () => {
    const rows = [...book, ...['09', '10', '11'].map((m) => mv(`2026-${m}-15`, 'החזר מחבר', 500))]
    const note = newNote({ text: 'החזר על הדירה', effect: 'not_income', ref: incomeKey('החזר מחבר'), source: 'manual' })
    expect(readIncome([], rows, []).total('2026-11')).toBe(22000)
    const b = readIncome([], rows, [note])
    expect(b.total('2026-11')).toBe(21500)
    expect(b.sources.find((s) => s.excluded === 'user')?.note?.id).toBe(note.id)
  })
})

describe('מה שיוצא ישירות מהחשבון', () => {
  const manual = (date: string, amount: number) =>
    ({ id: `x${next++}`, date, chargeDate: date, amount, manual: true }) as Transaction

  it('נספר לפי חודש, בלי חיוב הכרטיס', () => {
    const rows = [
      mv('2026-11-01', 'שכירות', -5000),
      mv('2026-11-10', 'חיוב לכרטיס ויזה 0000', -8000, { kind: 'card_settlement' }),
      mv('2026-11-20', 'עמלה', -12, { kind: 'fee' }),
    ]
    expect(directExpenses(rows, []).get('2026-11')).toBe(5012)
  })

  it('תשלום שכבר נרשם ידנית אינו נספר שוב', () => {
    const rows = [mv('2026-11-01', 'שכירות', -5000), mv('2026-11-03', 'חשמל', -463.2)]
    expect(directExpenses(rows, [manual('2026-11-02', 5000), manual('2026-11-05', 460)]).get('2026-11')).toBeUndefined()
    // אותו סכום בחודש אחר הוא תשלום אחר
    expect(directExpenses(rows, [manual('2026-10-02', 5000)]).get('2026-11')).toBeCloseTo(5463.2)
  })

  it('תשלום ידני אחד מסתיר תנועה אחת, גם כשיש שתיים באותו סכום', () => {
    const rows = [mv('2026-11-01', 'ועד בית', -250), mv('2026-11-15', 'גינון', -250)]
    const twins = enteredByHand(rows, [manual('2026-11-02', 250)])
    expect([...twins]).toEqual([rows[0].id])
    expect(directExpenses(rows, [manual('2026-11-02', 250)]).get('2026-11')).toBe(250)
  })
})
