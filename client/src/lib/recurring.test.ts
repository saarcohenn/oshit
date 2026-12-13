import { describe, expect, it } from 'vitest'
import type { Transaction } from '../types'
import { normalizeMerchant } from './merchant'
import { applyPayees, groupPayees } from './payee'
import { chargeAmount, findMaybeRecurring, findRecurring, nextCharge } from './recurring'
import { periodText } from './recurringText'

let next = 0
/** עסקה מומצאת. נתונים אמיתיים אינם נכנסים למאגר */
function tx(merchant: string, date: string, amount: number, patch: Partial<Transaction> = {}): Transaction {
  return {
    id: `t${next++}`,
    card: 'ויזה 0000',
    date,
    chargeDate: date,
    merchant,
    merchantKey: merchant,
    amount,
    originalAmount: amount,
    currency: 'ILS',
    kind: 'רגילה',
    installment: null,
    category: 'dining',
    necessity: 'optional',
    source: 'test.xlsx',
    ...patch,
  } as Transaction
}

const subscription = { category: 'subscriptions' } as const
/** מוודא שהנתונים נמשכים עד התאריך, כדי שסדרה לא תיראה כאילו הופסקה */
const until = (date: string) => tx('סופר', date, 333, { category: 'groceries', necessity: 'mandatory' })

describe('מה שחוזר אינו בהכרח קבוע', () => {
  /*
   * הדיווח מדצמבר 2026: שתי ארוחות באותה המבורגריה, בשני חודשים ובסכום דומה,
   * הוצגו כ"חיוב קבוע של כ-140 ₪ בחודש" עם הצעה לבטל אותו.
   */
  it('שתי ארוחות בשני חודשים אינן מנוי', () => {
    const rows = [tx('בורגר הפינה', '2026-10-18', 136), tx('בורגר הפינה', '2026-11-21', 144), until('2026-12-01')]
    expect(findRecurring(rows)).toEqual([])
  })

  it('גם לא כשהסכום זהה לחלוטין', () => {
    const rows = [tx('בורגר הפינה', '2026-10-18', 140), tx('בורגר הפינה', '2026-11-18', 140), until('2026-12-01')]
    expect(findRecurring(rows)).toEqual([])
  })

  it('מסעדה שחוזרים אליה כל חודש בסכומים שונים היא הרגל, לא חיוב קבוע', () => {
    const rows = [
      tx('בורגר הפינה', '2026-08-18', 136),
      tx('בורגר הפינה', '2026-09-17', 163),
      tx('בורגר הפינה', '2026-10-18', 127),
      tx('בורגר הפינה', '2026-11-18', 144),
    ]
    expect(findRecurring(rows)).toEqual([])
  })

  it('סופר שקונים בו כמה פעמים בחודש אינו חיוב קבוע', () => {
    // עשר שקלים של שקיות באותו תאריך בכל חודש לא הופכים את הסופר למנוי
    const rows = ['08', '09', '10', '11'].flatMap((m, i) => [
      tx('שופרסל', `2026-${m}-03`, 420 + i * 17, { category: 'groceries' }),
      tx('שופרסל', `2026-${m}-12`, 10, { category: 'groceries' }),
      tx('שופרסל', `2026-${m}-24`, 388 - i * 9, { category: 'groceries' }),
    ])
    expect(findRecurring(rows)).toEqual([])
  })

  it('קנייה בתשלומים אינה חיוב קבוע: יש לה סוף', () => {
    const rows = ['08', '09', '10', '11'].map((m, i) =>
      tx('רהיטי הצפון', `2026-${m}-02`, 400, { category: 'shopping', installment: { current: i + 1, total: 12 } }),
    )
    expect(findRecurring(rows)).toEqual([])
  })
})

describe('מה שכן קבוע', () => {
  it('מנוי מזוהה אחרי שני חיובים זהים במרווח של חודש', () => {
    const rows = [tx('Netflix', '2026-10-05', 54.9, subscription), tx('Netflix', '2026-11-05', 54.9, subscription)]
    const [r] = findRecurring(rows)
    expect(r).toMatchObject({ basis: 'pattern', frequency: 'monthly', steady: true, ended: false })
    expect(r.monthlyCost).toBeCloseTo(54.9)
    expect(r.charges.map((t) => t.date)).toEqual(['2026-11-05', '2026-10-05'])
  })

  it('חיוב זהה שלוש פעמים ברצף מזוהה בכל קטגוריה', () => {
    const rows = ['09', '10', '11'].map((m) => tx('חוג קדרות', `2026-${m}-01`, 280, { category: 'entertainment' }))
    expect(findRecurring(rows)).toHaveLength(1)
  })

  it('מנוי במטבע חוץ מזוהה לפי המחיר המקורי, גם כשהשער זז', () => {
    const usd = { ...subscription, currency: 'USD', originalAmount: 20 }
    const rows = [tx('Claude', '2026-09-12', 74.1, usd), tx('Claude', '2026-10-12', 71.9, usd), tx('Claude', '2026-11-12', 76.4, usd)]
    const [r] = findRecurring(rows)
    expect(r.steady).toBe(true)
    expect(r.rise).toBeUndefined()
    expect(r.monthlyCost).toBeCloseTo(76.4)
  })

  it('הוראת קבע מזוהה כבר בחיוב הראשון, כי חברת האשראי אמרה', () => {
    const rows = [tx('עמותה', '2026-11-02', 100, { kind: 'הוראת קבע', category: 'other' })]
    expect(findRecurring(rows)[0]).toMatchObject({ basis: 'standing_order', frequency: 'monthly' })
  })

  it('חשבון דו-חודשי בסכום משתנה נחלק לשניים', () => {
    const power = { category: 'utilities', necessity: 'mandatory' } as const
    const rows = [
      tx('חברת החשמל', '2026-05-12', 400, power),
      tx('חברת החשמל', '2026-07-13', 520, power),
      tx('חברת החשמל', '2026-09-11', 640, power),
      tx('חברת החשמל', '2026-11-12', 440, power),
    ]
    const [r] = findRecurring(rows)
    expect(r).toMatchObject({ frequency: 'bimonthly', steady: false })
    expect(r.monthlyCost).toBeCloseTo(250)
  })

  it('כמה שירותים אצל אותו בית עסק נספרים יחד', () => {
    const rows = ['09', '10', '11'].flatMap((m) => [
      tx('Apple', `2026-${m}-03`, 11.9, subscription),
      tx('Apple', `2026-${m}-19`, 39.9, subscription),
    ])
    const [r] = findRecurring(rows)
    expect(r.monthlyCost).toBeCloseTo(51.8)
    expect(r.charges).toHaveLength(6)
  })
})

describe('כמה חיובים אצל ספק אחד', () => {
  const months = ['06', '07', '08', '09', '10', '11']
  const every = (day: string, amounts: number | number[], category = 'insurance') =>
    months.map((m, i) => tx('ספק לדוגמה', `2026-${m}-${day}`, Array.isArray(amounts) ? amounts[i] : amounts, { category }))
  const cost = (...rows: Transaction[][]) => {
    const found = findRecurring([...rows.flat(), tx('סופר', '2026-12-08', 333, { category: 'groceries' })])
    return found.filter((r) => !r.ended).reduce((s, r) => s + r.monthlyCost, 0)
  }

  it('שני קווים זהים ביום אחד, ולצדם שירות במחיר אחר: כולם נספרים', () => {
    expect(cost(every('05', 39.9), every('05', 39.9), every('05', 99.9))).toBeCloseTo(179.7)
  })

  it('סכום קבוע ולידו סכום שמשתנה, גם כשהשינוי גדול', () => {
    expect(cost(every('02', 85), every('18', [210, 232, 248, 260, 241, 255]))).toBeCloseTo(326)
    expect(cost(every('12', 65), every('12', [150, 180, 320, 560, 610, 400]))).toBeCloseTo(435)
  })

  it('קו אחד מתוך שניים שהתייקר', () => {
    expect(cost(every('05', 39.9), every('05', [39.9, 39.9, 39.9, 49.9, 49.9, 49.9]))).toBeCloseTo(89.8)
  })

  it('תשלום מזדמן לצד החיוב הקבוע אינו חיוב קבוע', () => {
    const once = (date: string, amount: number) => tx('ספק לדוגמה', date, amount, { category: 'insurance' })
    expect(cost(every('04', 85), [once('2026-10-20', 400), once('2026-11-21', 450)])).toBeCloseTo(85)
    expect(cost(every('04', 85), [once('2026-08-11', 1900)])).toBeCloseTo(85)
  })
})

describe('מה שמגיע פעם בחודשיים', () => {
  const tax = { category: 'housing', necessity: 'mandatory' } as const
  /** חיוב כל חודשיים, מאפריל 2025 ועד אוקטובר 2026 */
  const dates = ['2025-04-03', '2025-06-03', '2025-08-04', '2025-10-05', '2025-12-03', '2026-02-03', '2026-04-05', '2026-06-03', '2026-08-03', '2026-10-04']
  const bill = (name: (i: number) => string, amount: (i: number) => number = () => 900) =>
    dates.map((date, i) => tx(name(i), date, amount(i), { ...tax, merchantKey: normalizeMerchant(name(i)) }))
  const end = tx('סופר', '2026-11-20', 333, { category: 'groceries' })

  /*
   * הדיווח מדצמבר 2026: אותה ארנונה הופיעה פעמיים, בשני שמות, וליד כל אחד רשימה של
   * כל החודשים שבהם חויב. כל שם לבדו מגיע במרווח אחר, ולכן גם העלות הייתה שגויה.
   */
  it('שני שמות של אותו חשבון הם שורה אחת, והמרווח נקרא מכולם יחד', () => {
    const rows = [...bill((i) => (i < 4 || i === 7 ? 'עירית אלון מיסים' : 'עיריית אלון - ארנונה')), end]
    const merged = applyPayees(rows, groupPayees(rows, []))
    const found = findRecurring(merged)
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ frequency: 'bimonthly', steady: true, ended: false, mixed: false })
    expect(found[0].charges).toHaveLength(10)
    expect(found[0].monthlyCost).toBeCloseTo(450)
    expect(chargeAmount(found[0])).toBeCloseTo(900)
    expect(periodText(found[0])).toBe('מאפריל 2025 ועד היום')
  })

  it('שני חשבונות דו-חודשיים אצל אותו גוף נשארים דו-חודשיים', () => {
    const rows = [...bill(() => 'עירית אלון מיסים'), ...bill(() => 'עירית אלון מיסים', () => 260), end]
    const [found] = findRecurring(rows)
    expect(found).toMatchObject({ frequency: 'bimonthly', mixed: false })
    expect(found.monthlyCost).toBeCloseTo(580)
  })

  it('חיובים במרווחים שונים אצל אותו גוף נספרים יחד לפי חודש', () => {
    const monthly = ['06', '07', '08', '09', '10', '11'].map((m) => tx('מבטח', `2026-${m}-10`, 100, { category: 'insurance' }))
    const quarterly = ['02', '05', '08', '11'].map((m) => tx('מבטח', `2026-${m}-20`, 300, { category: 'insurance' }))
    const [found] = findRecurring([...monthly, ...quarterly])
    expect(found).toMatchObject({ frequency: 'monthly', mixed: true })
    expect(found.monthlyCost).toBeCloseTo(200)
    expect(nextCharge(found.rhythms, '2026-12-01')).toBe('2026-12')
  })

  it('מי שסומן חודשי ומגיע כל חודשיים: הסימון נשאר, והסתירה נאמרת', () => {
    const rows = [...bill(() => 'ארנונה'), end]
    expect(findRecurring(rows, { ארנונה: 'monthly' })[0]).toMatchObject({ basis: 'user', frequency: 'monthly', arrives: 'bimonthly' })
    expect(findRecurring(rows, { ארנונה: 'bimonthly' })[0].arrives).toBeUndefined()
    // שני חיובים עוד לא סותרים אף אחד
    expect(findRecurring([...rows.slice(8, 10), end], { ארנונה: 'monthly' })[0].arrives).toBeUndefined()
  })

  it('סימון שגוי לא גורם לו להיראות כמי שהופסק', () => {
    // חודשיים מהחיוב האחרון: איחור לחיוב חודשי, ובדיוק בזמן לדו-חודשי
    const rows = [...bill(() => 'ארנונה'), tx('סופר', '2026-12-04', 333, { category: 'groceries' })]
    expect(findRecurring(rows, { ארנונה: 'monthly' })[0]).toMatchObject({ arrives: 'bimonthly', ended: false })
    const later = [...rows, tx('סופר', '2027-02-20', 333, { category: 'groceries' })]
    expect(findRecurring(later, { ארנונה: 'monthly' })[0].ended).toBe(true)
  })

  it('החיוב הבא: תקופה אחרי האחרון, ואף פעם לא בעבר', () => {
    const next = (frequency: 'monthly' | 'bimonthly', last: string) => nextCharge([{ frequency, dates: [last] }], '2026-12-13')
    expect(next('bimonthly', '2026-10-10')).toBe('2026-12')
    expect(next('bimonthly', '2026-08-10')).toBe('2026-12')
    expect(next('monthly', '2026-10-10')).toBe('2026-12')
    expect(next('monthly', '2026-12-10')).toBe('2027-01')
    const two = [{ frequency: 'yearly' as const, dates: ['2026-03-10'] }, { frequency: 'quarterly' as const, dates: ['2026-11-10'] }]
    expect(nextCharge(two, '2026-12-13')).toBe('2027-02')
  })

  it('מה שכבר נקנה ועוד לא ירד מהחשבון הוא החיוב הבא', () => {
    const dates = ['2026-11-10', '2027-01-10']
    expect(nextCharge([{ frequency: 'bimonthly', dates }], '2026-12-13')).toBe('2027-01')
    // לפני יום החיוב: של דצמבר קודם לזה של ינואר
    const monthly = ['2026-11-10', '2026-12-10', '2027-01-10']
    expect(nextCharge([{ frequency: 'monthly', dates: monthly }], '2026-12-05')).toBe('2026-12')
    expect(nextCharge([{ frequency: 'monthly', dates: monthly }], '2026-12-13')).toBe('2027-01')
  })
})

describe('ממתי', () => {
  it('נמשך, נגמר, או חיוב אחד', () => {
    expect(periodText({ months: ['2025-04', '2025-06', '2026-10'], ended: false })).toBe('מאפריל 2025 ועד היום')
    expect(periodText({ months: ['2025-04', '2025-06', '2026-02'], ended: true })).toBe('מאפריל 2025 ועד פברואר 2026')
    expect(periodText({ months: ['2026-11'], ended: false })).toBe('מאז נובמבר 2026')
    expect(periodText({ months: ['2026-03'], ended: true })).toBe('פעם אחת, במרץ 2026')
  })
})

describe('התייקרות והפסקה', () => {
  it('מזהה מחיר שעלה, וכמה', () => {
    const rows = [
      tx('סלולר', '2026-08-04', 59.9, { category: 'communication', necessity: 'mandatory' }),
      tx('סלולר', '2026-09-04', 59.9, { category: 'communication', necessity: 'mandatory' }),
      tx('סלולר', '2026-10-04', 59.9, { category: 'communication', necessity: 'mandatory' }),
      tx('סלולר', '2026-11-04', 79.9, { category: 'communication', necessity: 'mandatory' }),
    ]
    const [r] = findRecurring(rows)
    expect(r.rise).toMatchObject({ from: 59.9, to: 79.9, date: '2026-11-04' })
    expect(r.rise!.monthly).toBeCloseTo(20)
    expect(r.monthlyCost).toBeCloseTo(79.9)
  })

  it('מנוי שהפסיק לחייב מסומן ככזה', () => {
    const rows = [
      tx('חדר כושר', '2026-06-01', 249, subscription),
      tx('חדר כושר', '2026-07-01', 249, subscription),
      tx('חדר כושר', '2026-08-01', 249, subscription),
      until('2026-11-28'),
    ]
    expect(findRecurring(rows)[0].ended).toBe(true)
  })

  it('כרטיס שהקובץ שלו עוד לא יובא אינו נראה כאילו הופסק', () => {
    const other = { ...subscription, card: 'ויזה 1111' }
    const rows = [
      tx('Spotify', '2026-08-01', 19.9, other),
      tx('Spotify', '2026-09-01', 19.9, other),
      tx('Spotify', '2026-10-01', 19.9, other),
      until('2026-12-10'),
    ]
    expect(findRecurring(rows)[0].ended).toBe(false)
  })
})

describe('מה שהמשתמש אמר קודם לכול', () => {
  const rows = ['09', '10', '11'].map((m) => tx('Netflix', `2026-${m}-05`, 54.9, subscription))

  it('חד-פעמי יוצא מהרשימה גם כשהדפוס ברור', () => {
    expect(findRecurring(rows, { Netflix: 'oneoff' })).toEqual([])
  })

  it('תדירות שנבחרה לא מקפיאה את המחיר הישן, ולא מונה שירות שהופסק', () => {
    const gym = ['06', '07', '08', '09', '10', '11'].map((m, i) => tx('מועדון', `2026-${m}-01`, i < 3 ? 199 : 239, { category: 'health' }))
    const [raised] = findRecurring(gym, { מועדון: 'monthly' })
    expect(raised).toMatchObject({ basis: 'user', rise: { from: 199, to: 239 } })
    expect(raised.monthlyCost).toBeCloseTo(239)

    const tv = ['06', '07', '08'].map((m) => tx('ספק', `2026-${m}-05`, 120, { category: 'communication' }))
    const net = ['06', '07', '08', '09', '10', '11'].map((m) => tx('ספק', `2026-${m}-05`, 99.9, { category: 'communication' }))
    expect(findRecurring([...tv, ...net], { ספק: 'monthly' })[0].monthlyCost).toBeCloseTo(99.9)
  })

  it('הוראת קבע בשני סכומים שונים: המרווח ביניהם קובע כל כמה זמן', () => {
    const order = { kind: 'הוראת קבע', category: 'utilities' } as const
    const [found] = findRecurring([tx('תאגיד המים', '2026-09-17', 540, order), tx('תאגיד המים', '2026-11-17', 690, order)])
    expect(found).toMatchObject({ basis: 'standing_order', frequency: 'bimonthly' })
    expect(found.monthlyCost).toBeCloseTo(307.5)
  })

  it('תשלום שהפסיקו להקליד נחשב כמי שהופסק, גם כשסומן חודשי', () => {
    const card = ['01', '02', '03', '04', '05', '06', '07', '08'].map((m) => tx('סופר', `2026-${m}-20`, 300 + Number(m), { category: 'groceries' }))
    const typed = ['01', '02', '03', '04'].map((m) => tx('חוג ציור', `2026-${m}-05`, 320, { category: 'kids', manual: true, card: 'תשלום ידני' }))
    const ended = (rows: Transaction[]) => findRecurring(rows, { 'חוג ציור': 'monthly' }).find((r) => r.merchant === 'חוג ציור')!.ended
    expect(ended([...card, ...typed])).toBe(true)
    // מי שמאחר להקליד לא נחשב כמי שהפסיק, וגם לא כשאין קובץ חדש להשוות אליו
    expect(ended([...card.slice(0, 6), ...typed])).toBe(false)
    expect(ended(typed)).toBe(false)
  })

  it('תדירות שנבחרה מספיקה גם עם חיוב אחד', () => {
    const [r] = findRecurring([tx('ביטוח דירה', '2026-11-02', 1200, { category: 'insurance' })], { 'ביטוח דירה': 'yearly' })
    expect(r).toMatchObject({ basis: 'user', frequency: 'yearly' })
    expect(r.monthlyCost).toBeCloseTo(100)
  })
})

/** מה שמוצג כ"אולי קבוע", אחרי שמה שכבר ידוע יצא */
const maybe = (rows: Transaction[], frequencies = {}) => findMaybeRecurring(rows, findRecurring(rows, frequencies), frequencies)

describe('מה שאולי קבוע, ומחכה לתשובה', () => {
  it('חזרה למסעדה או לסופר אינה שאלה ששווה לשאול', () => {
    const rows = [
      tx('בורגר הפינה', '2026-09-17', 140),
      tx('בורגר הפינה', '2026-10-18', 127),
      tx('בורגר הפינה', '2026-11-18', 144),
      tx('פיצה רומא', '2026-10-20', 90),
      tx('פיצה רומא', '2026-11-20', 90),
      until('2026-12-01'),
    ]
    expect(maybe(rows)).toEqual([])
  })

  it('אותו סכום פעמיים, במרווח של חודש, מחכה לחיוב השלישי או לתשובה', () => {
    const rows = [
      tx('חוג ציור', '2026-10-05', 180, { category: 'kids' }),
      tx('חוג ציור', '2026-11-05', 180, { category: 'kids' }),
      until('2026-11-20'),
    ]
    expect(findRecurring(rows)).toEqual([])
    expect(maybe(rows)).toMatchObject([{ merchantKey: 'חוג ציור', reason: 'few', frequency: 'monthly', amount: 180 }])
  })

  it('חיוב שנתי שחזר פעם אחת', () => {
    const rows = [
      tx('שמירת מקום', '2025-11-02', 99, { category: 'other' }),
      tx('שמירת מקום', '2026-11-03', 99, { category: 'other' }),
      until('2026-12-01'),
    ]
    expect(maybe(rows)).toMatchObject([{ reason: 'few', frequency: 'yearly' }])
  })

  it('חשבונית חודשית בסכום שמשתנה', () => {
    const rows = ['08', '09', '10', '11'].map((m, i) => tx('כביש אגרה', `2026-${m}-12`, 40 + i * 23, { category: 'transport' }))
    expect(maybe(rows)).toMatchObject([{ reason: 'varies', frequency: 'monthly' }])
    expect(maybe(rows)[0].amount).toBeCloseTo(74.5)
  })

  it('אותו סכום עם חודש חסר באמצע', () => {
    const rows = ['07', '08', '10', '11'].map((m) => tx('מורה לפסנתר', `2026-${m}-03`, 240, { category: 'kids' }))
    expect(maybe(rows)).toMatchObject([{ reason: 'gap', frequency: 'monthly', amount: 240 }])
  })

  it('דמי מנוי שמסתתרים בין הזמנות, ורק הם הראיה', () => {
    const rows = [
      ...['08', '09', '10', '11'].map((m) => tx('משלוחים', `2026-${m}-06`, 29.9)),
      ...['08-11', '08-27', '09-19', '10-02', '11-14'].map((d, i) => tx('משלוחים', `2026-${d}`, 88 + i * 7)),
    ]
    const [found] = maybe(rows)
    expect(found).toMatchObject({ reason: 'among', frequency: 'monthly', amount: 29.9 })
    expect(found.charges.map((t) => t.date)).toEqual(['2026-11-06', '2026-10-06', '2026-09-06', '2026-08-06'])

    // ואחרי "כן", רק דמי המנוי הם חיוב קבוע. ההזמנות נשארות קניות
    const [confirmed] = findRecurring(rows, { משלוחים: 'monthly' })
    expect(confirmed).toMatchObject({ basis: 'user', steady: true, lastDate: '2026-11-06' })
    expect(confirmed.monthlyCost).toBeCloseTo(29.9)
    expect(confirmed.charges).toHaveLength(4)
  })

  it('מנוי חדש, אחרי חיוב אחד בלבד. ישן שלא חזר אינו חדש', () => {
    const rows = [
      tx('אחסון ענן', '2026-11-20', 12.9, subscription),
      tx('קורס קצר', '2026-07-02', 60, subscription),
      until('2026-12-01'),
    ]
    expect(maybe(rows)).toMatchObject([{ merchantKey: 'אחסון ענן', reason: 'new', frequency: 'monthly' }])
  })

  it('מי שענה, לכאן או לכאן, לא נשאל שוב', () => {
    const rows = [
      tx('חוג ציור', '2026-10-05', 180, { category: 'kids' }),
      tx('חוג ציור', '2026-11-05', 180, { category: 'kids' }),
    ]
    expect(maybe(rows, { 'חוג ציור': 'monthly' })).toEqual([])
    expect(maybe(rows, { 'חוג ציור': 'oneoff' })).toEqual([])
  })

  it('מה שהפסיק מזמן לא שואלים עליו', () => {
    const rows = [
      tx('חוג ציור', '2026-03-05', 180, { category: 'kids' }),
      tx('חוג ציור', '2026-04-05', 180, { category: 'kids' }),
      until('2026-12-01'),
    ]
    expect(maybe(rows)).toEqual([])
  })
})
