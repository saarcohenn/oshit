import { describe, expect, it } from 'vitest'
import type { AccountMovement, Income, Transaction } from '../types'
import { newNote } from './contextNotes'
import { accountCoverage, countedIn, directExpenses, enteredByHand, incomeKey, NOT_IN_BANK, readIncome } from './income'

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

  it('שני קבצים באותו שם, שיובאו בזמנים שונים, לא ממלאים את החור שביניהם', () => {
    const later = (rows: AccountMovement[]) => rows.map((m) => ({ ...m, importedAt: '2026-12-09T00:00:00Z' }))
    const gap = accountCoverage([...span('2026-04-01', '2026-06-30'), ...later(span('2026-10-01', '2026-11-30'))])
    expect([...gap.keys()]).toEqual(['2026-04', '2026-05', '2026-06', '2026-10', '2026-11'])
    // ייבוא חוזר של אותו חשבון ממשיך את הקודם, גם כשכמעט שבועיים לא קרה בו כלום
    const next = accountCoverage([...span('2026-09-01', '2026-10-18'), ...later(span('2026-11-01', '2026-11-30'))])
    expect(next.get('2026-10')).toBe('full')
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

describe('הכנסה שהוקלדה בשם שאינו כתוב בקובץ', () => {
  const both = [...book, ...['09', '10', '11'].map((m) => mv(`2026-${m}-02`, 'עירייה משכורת', 11000))]
  const mine = income({ name: 'נועה', amount: 17000 })
  const partner = income({ name: 'איתי', amount: 10000 })

  it('נספרת פעם אחת, כל אחת מול הזיכוי הקרוב אליה, והמסך שואל', () => {
    const b = readIncome([partner, mine], both, [])
    expect(b.total('2026-11')).toBe(32500)
    expect(b.total('2026-12')).toBe(30400)
    expect(b.matches.get(mine.id)?.name).toBe(SALARY)
    expect(b.matches.get(partner.id)?.name).toBe('עירייה משכורת')
    expect([...b.unsure].sort()).toEqual([mine.id, partner.id].sort())
  })

  it('התשובה קובעת: אותו כסף נספר פעם אחת, והכנסה נוספת נספרת בנוסף', () => {
    const same = readIncome([{ ...mine, bankKey: incomeKey(SALARY) }], book, [])
    expect([same.total('2026-11'), same.unsure.size]).toEqual([21500, 0])
    const extra = readIncome([{ ...mine, bankKey: NOT_IN_BANK }], book, [])
    expect([extra.total('2026-11'), extra.unsure.size]).toEqual([38500, 0])
  })

  it('שורה אחת שמסכמת את שתי המשכורות לא מכפילה אותן', () => {
    expect(readIncome([income({ name: 'שנינו', amount: 30000 })], both, []).total('2026-11')).toBe(32500)
  })

  it('התאמה ודאית קודמת לניחוש, ולא שואלים עליה', () => {
    const named = income({ name: 'משכורת', amount: 12000 })
    const b = readIncome([mine, named], both, [])
    expect(b.matches.get(named.id)?.name).toBe('עירייה משכורת')
    expect([...b.unsure]).toEqual([mine.id])
  })

  it('שכר דירה, קצבה וסכום רחוק אינם משכורת, והם נוספים לה', () => {
    for (const name of ['שכר דירה', 'קצבת נכות', 'Rent']) {
      const b = readIncome([income({ name, amount: 14000 })], book, [])
      expect([b.total('2026-11'), b.unsure.size]).toEqual([35500, 0])
    }
    expect(readIncome([income({ name: 'שיעורים', amount: 900 })], book, []).total('2026-11')).toBe(22400)
  })

  it('זיכוי באותו שם שלא מגיע בכל חודש נספר פעם אחת, ועד שהקובץ מגיע נשאר הסכום שהוקלד', () => {
    const rows = [...span('2026-07-01', '2026-11-30'), mv('2026-08-20', 'העברה מסטודיו דוגמה', 1500), mv('2026-11-20', 'העברה מסטודיו דוגמה', 1700)]
    const b = readIncome([income({ name: 'סטודיו דוגמה', amount: 1600 })], rows, [])
    expect(['08', '10', '11', '12'].map((m) => b.total(`2026-${m}`))).toEqual([1500, 0, 1700, 1600])
    expect(b.unsure.size).toBe(0)
  })

  it('מי שהחליף עבודה: השם שהוקלד עובר למשכורת שעדיין נכנסת', () => {
    const rows = [...book.filter((m) => m.date < '2026-11-01'), ...span('2026-11-01', '2026-11-30'), mv('2026-11-08', 'מעסיק חדש משכורת', 21000)]
    const b = readIncome([income({ name: 'משכורת', amount: 19000, owner: 'אני' })], rows, [])
    expect(b.lines('2026-11')).toMatchObject([{ name: 'משכורת', owner: 'אני', amount: 21000 }])
  })
})

describe('הכנסה שהוקלדה לכל חודש בנפרד', () => {
  const typed = (month: string, amount: number, patch: Partial<Income> = {}) =>
    income({ name: 'משכורת דוגמה', owner: 'נועה', kind: 'oneoff', month, amount, ...patch })

  it('משכורת שהוקלדה חודש-חודש, אחר כך כקבועה, ומגיעה גם בקובץ, נספרת פעם אחת בכל חודש', () => {
    const always = income({ name: 'משכורת', owner: 'נועה', amount: 19000 })
    const monthly = [typed('2026-06', 18500), typed('2026-07', 18600), typed('2026-08', 18700), typed('2026-09', 19000)]
    const b = readIncome([always, ...monthly], book, [])
    expect(['05', '06', '07', '08', '09', '10', '11', '12'].map((m) => b.total(`2026-${m}`))).toEqual([
      19000, 18500, 18600, 18700, 19000, 19400, 21500, 19400,
    ])
    expect(b.lines('2026-09')).toMatchObject([{ name: 'משכורת דוגמה', owner: 'נועה', origin: 'bank' }])
    expect(b.lines('2026-10')).toMatchObject([{ name: 'משכורת', owner: 'נועה', origin: 'bank' }])
  })

  it('השם שהוקלד פעם אחת נשאר על הזיכוי גם בחודשים הבאים', () => {
    const rows = [...book, ...['09', '10', '11'].map((m) => mv(`2026-${m}-15`, 'העברה ממוסד כלשהו', 2500))]
    const b = readIncome([typed('2026-09', 2500, { name: 'קליניקה', owner: 'איתי' })], rows, [])
    expect(b.lines('2026-11').find((l) => l.amount === 2500)).toMatchObject({ name: 'קליניקה', owner: 'איתי', origin: 'bank' })
    expect(b.total('2026-09')).toBe(21500)
  })

  it('שם שניתן לזיכוי שמגיע מדי פעם מופיע בכל פעם שהוא מגיע', () => {
    const rows = [...book, mv('2026-09-20', 'העברה ממוסד כלשהו', 900), mv('2026-11-20', 'העברה ממוסד כלשהו', 1400)]
    const named = typed('2026-09', 900, { name: 'שיעורים', owner: 'איתי', bankKey: incomeKey('העברה ממוסד כלשהו') })
    const b = readIncome([named], rows, [])
    for (const month of ['2026-09', '2026-11']) {
      expect(b.lines(month).find((l) => l.amount < 2000)).toMatchObject({ name: 'שיעורים', owner: 'איתי', origin: 'bank' })
    }
  })

  it('סכום אחד שהוקלד על כמה זיכויים מאותו מקור הוא אותו כסף', () => {
    const rows = [...book, mv('2026-10-05', 'העברה ממוסד כלשהו', 1200), mv('2026-10-19', 'העברה ממוסד כלשהו', 800)]
    expect(readIncome([typed('2026-10', 2000, { name: 'קליניקה' })], rows, []).total('2026-10')).toBe(21400)
  })

  it('סכום שקרוב לזיכוי שאיש לא הזין נספר פעם אחת, והמסך שואל', () => {
    const rows = [...book, mv('2026-10-05', 'העברה ממוסד כלשהו', 1930)]
    const near = typed('2026-10', 2000, { name: 'קליניקה' })
    const b = readIncome([near], rows, [])
    expect([b.total('2026-10'), b.unsure.has(near.id)]).toEqual([21330, true])
    // כשיש מי שהזין את הסכום המדויק, הזיכוי שלו והקרוב הוא הכנסה אחרת
    const exact = typed('2026-10', 1930, { name: 'שיעורים' })
    expect(readIncome([near, exact], rows, []).total('2026-10')).toBe(23330)
  })

  it('הכנסה שהוזנה מראש, בסכום שמגיע בכל חודש, היא זו שצפויה', () => {
    const rows = [...book, ...['09', '10', '11'].map((m) => mv(`2026-${m}-20`, 'ביטוח לאומי', 342))]
    const named = readIncome([typed('2026-12', 342, { name: 'ביטוח לאומי ילדים' })], rows, [])
    expect(named.lines('2026-12').filter((l) => l.amount === 342)).toMatchObject([{ name: 'ביטוח לאומי ילדים', origin: 'typed' }])
    expect(named.unsure.size).toBe(0)
    // בשם אחר זה עדיין נספר פעם אחת, אבל אין על החודש קובץ שיאשר, ולכן שואלים
    const other = readIncome([typed('2026-12', 342, { name: 'ילדים' })], rows, [])
    expect(other.lines('2026-12').filter((l) => l.amount === 342)).toHaveLength(1)
    expect(other.unsure.size).toBe(1)
  })

  it('שתי הכנסות באותו סכום וזיכוי אחד: אחת מהן הגיעה למקום אחר', () => {
    const rows = [...book, mv('2026-10-05', 'העברה ממוסד כלשהו', 2000)]
    const twice = [typed('2026-10', 2000, { name: 'קליניקה' }), typed('2026-10', 2000, { name: 'שיעורים' })]
    expect(readIncome(twice, rows, []).total('2026-10')).toBe(23400)
  })

  it('אותו שם פעמיים באותו חודש: מה שנכנס לחשבון נספר ממנו, והשאר נוסף', () => {
    const b = readIncome([typed('2026-11', 21500), typed('2026-11', 6000)], book, [])
    expect(b.total('2026-11')).toBe(27500)
  })

  it('חודש שהקובץ מתחיל באמצעו: המשכורת שהוקלדה היא זו שצפויה, ולא עוד אחת', () => {
    const rows = [mv('2026-08-15', 'עמלה', -1, { kind: 'fee' }), ...book]
    const b = readIncome([typed('2026-08', 18700), typed('2026-09', 19000)], rows, [])
    expect(b.lines('2026-08')).toMatchObject([{ amount: 18700, origin: 'typed' }])
  })

  it('משכורת קבועה של בן הזוג, שנכנסת לחשבון אחר, לא נבלעת בזו שבקובץ', () => {
    const b = readIncome([income({ name: 'משכורת', owner: 'איתי', amount: 17000 }), typed('2026-09', 19000)], book, [])
    expect([b.total('2026-09'), b.total('2026-11')]).toEqual([36000, 38500])
  })

  it('משכורת שהסכום שלה רחוק ממה שנכנס נספרת פעם אחת, והמסך שואל', () => {
    const other = income({ name: 'משכורת', amount: 11000 })
    const b = readIncome([other], book, [])
    expect([b.total('2026-11'), b.unsure.has(other.id)]).toEqual([21500, true])
    // הוקלדה לחודש מסוים: מי שהקליד ידע כמה, ולכן זו הכנסה אחרת
    expect(readIncome([typed('2026-11', 11000)], book, []).total('2026-11')).toBe(32500)
  })

  it('מקור שנבחר ביד מתאר רק את החודש של ההכנסה, והקבועה נשארת על השאר', () => {
    const always = income({ name: 'משכורת', owner: 'נועה', amount: 19000 })
    const b = readIncome([always, typed('2026-10', 15000, { bankKey: incomeKey(SALARY) })], book, [])
    expect(b.lines('2026-10')).toMatchObject([{ name: 'משכורת דוגמה', amount: 19400 }])
    expect(b.lines('2026-11')).toMatchObject([{ name: 'משכורת', amount: 21500 }])
  })

  it('שתי הכנסות שנבחר להן אותו זיכוי הן אותו כסף, והמסך יודע לומר איפה הן נספרו', () => {
    const bankKey = incomeKey(SALARY)
    const first = income({ name: 'נועה', amount: 19000, bankKey })
    const second = income({ name: 'עבודה', amount: 17000, bankKey })
    const month = typed('2026-10', 19400, { bankKey })
    const b = readIncome([first, second, month], book, [])
    expect([b.total('2026-10'), b.total('2026-11')]).toEqual([19400, 21500])
    expect(countedIn(second, b.lines('2026-11'), b)?.income).toBe(first)
    expect(countedIn(first, b.lines('2026-10'), b)?.income).toBe(month)
    expect(countedIn(first, b.lines('2026-11'), b)).toBeUndefined()
  })
})

describe('קובץ שנגמר לפני המשכורת או מתחיל אחריה', () => {
  const paid = (dates: string[]) => dates.map((date) => mv(date, SALARY, 19000))

  it('משכורת שעוד לא איחרה צפויה, גם כשהקובץ מכסה כמעט את כל החודש', () => {
    const rows = [...span('2026-08-01', '2026-11-27'), ...paid(['2026-08-30', '2026-09-30', '2026-10-30'])]
    const b = readIncome([], rows, [])
    expect(b.lines('2026-11')).toMatchObject([{ amount: 19000, origin: 'expected' }])
    expect([b.total('2026-12'), b.regular]).toEqual([19000, 19000])
    // שבועיים אחרי המועד היא כבר לא מאחרת, היא לא הגיעה
    const late = readIncome([], [...rows, mv('2026-12-14', 'עמלה', -1, { kind: 'fee' })], [])
    expect([late.total('2026-11'), late.regular]).toEqual([0, 0])
  })

  it('קובץ שמתחיל יומיים אחרי המשכורת לא מציג חודש בלי הכנסה', () => {
    const rows = [...span('2026-09-04', '2026-11-30'), ...paid(['2026-10-01', '2026-11-01'])]
    expect(readIncome([], rows, []).lines('2026-09')).toMatchObject([{ amount: 19000, origin: 'expected' }])
    // מי שמקבל משכורת ב-9 והתחיל לעבוד באוקטובר לא קיבל בספטמבר
    const started = [...span('2026-09-04', '2026-11-30'), ...paid(['2026-10-09', '2026-11-09'])]
    expect(readIncome([], started, []).total('2026-09')).toBe(0)
  })
})

describe('כמה הכנסות מאותו מקור', () => {
  const MONTHS = ['09', '10', '11']
  /** בנק שכותב על שתי המשכורות אותו דבר */
  const couple = [
    ...span('2026-09-01', '2026-11-30'),
    ...MONTHS.flatMap((m) => [mv(`2026-${m}-01`, 'משכורת', 14000), mv(`2026-${m}-09`, 'משכורת', 11000)]),
  ]
  const noa = income({ name: 'משכורת נועה', owner: 'נועה', amount: 13800 })
  const itay = income({ name: 'משכורת איתי', owner: 'איתי', amount: 11200 })

  it('שתי משכורות באותו תיאור הן שורה אחת על שם שני בני הזוג, ולא משכורת שלישית', () => {
    const b = readIncome([noa, itay], couple, [])
    expect(['08', '09', '11', '12'].map((m) => b.total(`2026-${m}`))).toEqual([25000, 25000, 25000, 25000])
    expect(b.lines('2026-11')).toMatchObject([{ name: 'משכורת נועה, משכורת איתי', owner: 'נועה, איתי', origin: 'bank' }])
    expect(b.unsure.size).toBe(0)
  })

  it('לפני הקובץ הראשון כל אחת מהן נספרת לפי מה שהוקלד עליה', () => {
    const b = readIncome([noa, itay], couple, [])
    expect(b.lines('2026-08').map((l) => [l.name, l.amount, l.origin])).toEqual([
      ['משכורת נועה', 13800, 'typed'],
      ['משכורת איתי', 11200, 'typed'],
    ])
  })

  it('הכנסה שלישית, שאין לה מקום במקור, נוספת', () => {
    const third = income({ name: 'משכורת', owner: 'נועה', amount: 6000 })
    expect(readIncome([noa, itay, third], couple, []).total('2026-11')).toBe(31000)
  })

  it('משכורת אחת שחולקה לשני זיכויים נשארת אחת', () => {
    const b = readIncome([income({ name: 'משכורת', amount: 25000 })], couple, [])
    expect([b.total('2026-11'), b.lines('2026-11').length]).toEqual([25000, 1])
  })
})

describe('בונוס ומשכורת 13', () => {
  const always = income({ name: 'משכורת', owner: 'נועה', amount: 19000 })
  const extra = (name: string, month: string, amount: number) => income({ name, owner: 'נועה', kind: 'oneoff', month, amount })
  const withBonus = [...book.slice(0, -1), mv('2026-11-08', SALARY, 27400)]

  it('בונוס שנכנס בתוך ההעברה של המשכורת נספר פעם אחת, ובלי לשאול', () => {
    const b = readIncome([always, extra('בונוס', '2026-11', 8000)], withBonus, [])
    expect([b.total('2026-11'), b.total('2026-12'), b.unsure.size]).toEqual([27400, 19400, 0])
  })

  it('גם כשהמשכורת של אותו חודש הוקלדה לצידו', () => {
    const typed = [extra('משכורת', '2026-11', 19400), extra('בונוס', '2026-11', 8000)]
    expect(readIncome(typed, withBonus, []).total('2026-11')).toBe(27400)
  })

  it('כסף בשם אחר שנראה כמו הקפיצה במשכורת נספר פעם אחת, והמסך שואל', () => {
    const side = extra('שיעורים', '2026-11', 8000)
    const b = readIncome([always, side], withBonus, [])
    expect([b.total('2026-11'), b.unsure.has(side.id)]).toEqual([27400, true])
  })

  it('בונוס שהסכום שלו רחוק ממה שנוסף למשכורת עדיין נספר פעם אחת, והמסך שואל', () => {
    const gross = extra('בונוס', '2026-11', 11000)
    const b = readIncome([always, gross], withBonus, [])
    expect([b.total('2026-11'), b.unsure.has(gross.id)]).toEqual([27400, true])
    // מתנה לא מגיעה מהמעסיק, ולכן סכום רחוק הוא כסף אחר
    expect(readIncome([always, extra('מתנה', '2026-11', 11000)], withBonus, []).total('2026-11')).toBe(38400)
  })

  it('תנודה רגילה במשכורת אינה הכנסה קטנה שהוקלדה לצידה', () => {
    expect(readIncome([always, extra('שיעורים', '2026-10', 400)], book, []).total('2026-10')).toBe(19800)
  })

  it('הקפיצה במשכורת מתארת הכנסה אחת בלבד', () => {
    const b = readIncome([always, extra('בונוס', '2026-11', 8000), extra('מענק', '2026-11', 8000)], withBonus, [])
    expect(b.total('2026-11')).toBe(35400)
  })

  it('בונוס או משכורת 13 לחודש שאין עליו קובץ נוספים למשכורת הצפויה, גם באותו סכום', () => {
    for (const name of ['משכורת 13', 'בונוס', 'מתנה מההורים']) {
      const b = readIncome([always, extra(name, '2026-12', 19400)], book, [])
      expect([b.total('2026-12'), b.unsure.size]).toEqual([38800, 0])
    }
    // בלי קובץ בכלל: אותו שם ואותו בעלים, אבל משכורת 13 אינה המשכורת
    expect(readIncome([always, extra('משכורת 13', '2026-12', 18000)], [], []).total('2026-12')).toBe(37000)
  })

  it('תאריך בשם של המשכורת לא הופך אותה למשכורת 13', () => {
    const dated = extra('משכורת 13/12', '2026-12', 19400)
    expect(readIncome([always, dated], book, []).total('2026-12')).toBe(19400)
  })
})

describe('הקובץ הראשון, עם חודש אחד', () => {
  const first = [...span('2026-11-01', '2026-11-30'), mv('2026-11-03', 'העברה מדייר', 4200)]

  it('הכנסה קבועה שהוקלדה באותו סכום בדיוק היא זו שנכנסה, והמסך שואל', () => {
    const rent = income({ name: 'שכירות מהדירה', amount: 4200 })
    const b = readIncome([rent], first, [])
    expect([b.total('2026-11'), b.total('2026-12'), b.unsure.has(rent.id)]).toEqual([4200, 4200, true])
  })

  it('סכום אחר, או מקור שלא הגיע בכל חודש, הם לא מספיק', () => {
    expect(readIncome([income({ name: 'שכירות מהדירה', amount: 3900 })], first, []).total('2026-11')).toBe(8100)
    const months = [...first, mv('2026-09-01', 'עמלה', -1, { kind: 'fee' })]
    expect(readIncome([income({ name: 'שיעורים', amount: 4200 })], months, []).total('2026-11')).toBe(8400)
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
