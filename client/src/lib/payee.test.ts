import { describe, expect, it } from 'vitest'
import type { MerchantRule, Transaction } from '../types'
import { FALLBACK_CATEGORY } from './categories'
import { normalizeMerchant } from './merchant'
import {
  answerSame,
  applyPayees,
  bankNames,
  classifiedStores,
  groupPayees,
  homeKey,
  joinStores,
  looksAlike,
  notesOnPayees,
  otherNames,
  payeeKey,
  similarStores,
  splitNames,
  storeNamed,
  withStoreRule,
} from './payee'

let next = 0
/** עסקה מומצאת. נתונים אמיתיים אינם נכנסים למאגר */
function tx(merchant: string, date = '2026-10-01', patch: Partial<Transaction> = {}): Transaction {
  return {
    id: `t${next++}`,
    card: 'ויזה 0000',
    date,
    chargeDate: date,
    merchant,
    merchantKey: normalizeMerchant(merchant),
    amount: 100,
    originalAmount: 100,
    currency: 'ILS',
    kind: 'רגילה',
    installment: null,
    category: 'housing',
    necessity: 'mandatory',
    source: 'test.xlsx',
    ...patch,
  } as Transaction
}

const key = normalizeMerchant
const rule = (merchant: string, patch: Omit<MerchantRule, 'merchantKey'>): MerchantRule => ({ merchantKey: key(merchant), ...patch })
/** בתי העסק, וכל אחד עם השמות שלו */
const stores = (transactions: Transaction[], rules: MerchantRule[] = []) =>
  [...new Set(groupPayees(transactions, rules).values())].map((p) => p.names.map((n) => n.name).sort())

describe('אותו גוף, כתוב אחרת', () => {
  it.each([
    ['עירית אלון מיסים', 'עירית אלון - ארנונה'],
    ['עיריית אלון ארנונה', 'עירית אלון אגף הגבייה'],
    ['ארנונה - אלון', 'עיריית אלון מסים'],
    ['סלולר אחד בע"מ', 'סלולר אחד'],
    ['סלולר אחד בע.מ', 'סלולר-אחד'],
    ['חברת חשמל', 'חברת החשמל לישראל בע״מ'],
    ['חברת החשמל הו"ק', 'חברת החשמל'],
    ['משלוחי ערב 8840121', 'משלוחי ערב 9310077'],
    ['STREAM.COM/BILL', 'stream com bill'],
  ])('%s = %s', (a, b) => expect(payeeKey(a)).toBe(payeeKey(b)))

  it.each([
    ['עירית אלון ארנונה', 'עירית ברוש ארנונה'],
    ['עירית אלון ארנונה', 'עירית אלון צהרון'],
    ['הדר ביטוח', 'דר ביטוח'],
    ['מבטח הדרך רכב', 'מבטח הדרך דירה'],
    ['כביש 6', 'כביש 7'],
    ['א.ב. שיווק', 'ב.א. שיווק'],
    // מיסים הם ארנונה רק אצל רשות מקומית
    ['מיסים ביעוץ', 'ארנונה ביעוץ'],
  ])('%s ≠ %s', (a, b) => expect(payeeKey(a)).not.toBe(payeeKey(b)))

  it('שם שכולו מספרים או סימנים נשאר הוא עצמו', () => {
    expect(payeeKey('1234567')).not.toBe(payeeKey('7654321'))
    expect(payeeKey('***')).not.toBe(payeeKey('---'))
  })
})

describe('מי שייך למי', () => {
  it('שני שמות של אותו חשבון הם בית עסק אחד, ושאר בתי העסק נשארים לחוד', () => {
    const rows = [tx('עירית אלון מיסים'), tx('עירית אלון - ארנונה'), tx('מבטח הדרך עסק')]
    expect(stores(rows)).toEqual([['עירית אלון - ארנונה', 'עירית אלון מיסים'], ['מבטח הדרך עסק']])
  })

  it('שם שנתתם לאחד חל גם על השני', () => {
    const rows = [tx('עירית אלון מיסים'), tx('עירית אלון - ארנונה')]
    const payees = groupPayees(rows, [rule('עירית אלון מיסים', { alias: 'הארנונה שלנו' })])
    expect(applyPayees(rows, payees).map((t) => t.merchant)).toEqual(['הארנונה שלנו', 'הארנונה שלנו'])
  })

  it('אותו שם שנתתם לשניים מאחד אותם, גם כשהשמות מהבנק לא דומים', () => {
    const rows = [tx('העברה 12'), tx('גבייה חודשית'), tx('סופר הגן')]
    const rules = [rule('העברה 12', { alias: 'ועד הבית' }), rule('גבייה חודשית', { alias: 'ועד  הבית' })]
    expect(stores(rows, rules)).toEqual([['גבייה חודשית', 'העברה 12'], ['סופר הגן']])
  })

  it('שמות שונים שנתתם משאירים אותם נפרדים', () => {
    const rows = [tx('עירית אלון מיסים'), tx('עירית אלון ארנונה')]
    const rules = [rule('עירית אלון מיסים', { alias: 'ארנונה של העסק' }), rule('עירית אלון ארנונה', { alias: 'ארנונה של הבית' })]
    expect(stores(rows, rules)).toHaveLength(2)
  })

  it('שם שהבנק חתך שייך לשם המלא, וגם השם שנתתם לו', () => {
    const rows = [tx('עירית האלון מי', '2026-08-01'), tx('עירית האלון מיסים', '2026-10-01')]
    expect(rows[0].merchant).toHaveLength(14)
    const payees = groupPayees(rows, [rule('עירית האלון מי', { alias: 'ארנונה' })])
    expect(new Set(payees.values()).size).toBe(1)
    expect(applyPayees(rows, payees)[1]).toMatchObject({ merchant: 'ארנונה', bankName: 'עירית האלון מיסים' })
    // בלי שם שנתתם, השלם מוצג
    expect(groupPayees(rows, []).get(key('עירית האלון מי'))!.name).toBe('עירית האלון מיסים')
  })

  it('שם חתוך שמתאים לשני שמות מלאים לא מנוחש', () => {
    const rows = [tx('בית מרקחת הדר '.trim()), tx('בית מרקחת הדר צפון'), tx('בית מרקחת הדר דרום')]
    expect(rows[0].merchant).toHaveLength(13)
    expect(stores(rows)).toHaveLength(3)
  })

  it('שם חתוך שייך לשם המלא גם כשהכתיב אחר', () => {
    const rows = [tx('עיריית אלון - א', '2026-08-01'), tx('עירית אלון - ארנונה')]
    expect(stores(rows)).toHaveLength(2)
    const bank = tx('עיריית הדר - א', '2026-08-01')
    expect(bank.merchant).toHaveLength(14)
    expect(stores([bank, tx('עירית הדר - ארנונה')])).toHaveLength(1)
  })

  it('13 תווים נחתכו ברווח, ולכן ההמשך הוא מילה חדשה ולא סוף של מילה', () => {
    expect(stores([tx('בית מרקחת הדר'), tx('בית מרקחת הדרים')])).toHaveLength(2)
    expect(stores([tx('בית מרקחת הדר'), tx('בית מרקחת הדר סניף צפון')])).toHaveLength(1)
  })

  it('הגדרה על שם שקובץ אחר השלים ממשיכה לחול, והשם הישן לא מוצג', () => {
    const rows = [tx('עירית האלון מיסים'), tx('עירית האלון מיסים', '2026-12-01')]
    const payee = groupPayees(rows, [rule('עירית האלון מי', { alias: 'ארנונה', frequency: 'bimonthly' })]).get(key('עירית האלון מיסים'))!
    expect(payee).toMatchObject({ key: key('עירית האלון מיסים'), name: 'ארנונה', rule: { frequency: 'bimonthly' } })
    expect(bankNames(payee)).toEqual([{ name: 'עירית האלון מיסים', keys: [key('עירית האלון מיסים')], count: 2 }])
  })

  it('שם שקובץ אחר השלים בחלק מהעסקאות מוצג פעם אחת', () => {
    const rows = [tx('עירית האלון מיסים', '2026-08-01', { merchantKey: key('עירית האלון מי') }), tx('עירית האלון מיסים')]
    const payee = groupPayees(rows, []).get(key('עירית האלון מיסים'))!
    expect(bankNames(payee)).toMatchObject([{ name: 'עירית האלון מיסים', count: 2 }])
  })

  it('שם של 13 או 14 תווים מקובץ של חברת האשראי הוא שם שלם, ולא תחילה של שם אחר', () => {
    const from = (...formats: string[]) => ({ sightings: formats.map((format) => ({ file: `${format}.xlsx`, format, importedAt: '' })) })
    const pair = (...formats: string[]) => [
      tx('מאפיית השכונה', '2026-10-01', from(...formats)),
      tx('מאפיית השכונה קייטרינג', '2026-10-02', from('cal')),
    ]
    expect(stores(pair('cal'))).toHaveLength(2)
    expect(stores(pair('bank', 'cal'))).toHaveLength(2)
    expect(stores(pair('bank'))).toHaveLength(1)
    // עסקה ותיקה שחברת האשראי ראתה אחר כך, והשם הקצר של הבנק נשאר עליה
    expect(stores(pair('unknown', 'cal'))).toHaveLength(1)
  })

  it('שמות שנתתם ונבדלים רק במספר ארוך נשארים שניים. בשם מהבנק אותו מספר הוא אסמכתא', () => {
    const rows = [tx('הפול לדוגמה'), tx('חברה לביטוח דוגמה'), tx('משלוחי ערב 8840121'), tx('משלוחי ערב 9310077'), tx('גן ילדים')]
    const rules = [
      rule('הפול לדוגמה', { alias: 'ביטוח רכב 1234567' }),
      rule('חברה לביטוח דוגמה', { alias: 'ביטוח רכב 7654321' }),
    ]
    expect(stores(rows, rules)).toHaveLength(4)
    const payees = groupPayees(rows, rules)
    const own = payees.get(key('גן ילדים'))
    expect(storeNamed(payees, 'ביטוח רכב 1234567', own)?.key).toBe(key('הפול לדוגמה'))
    expect(storeNamed(payees, 'ביטוח רכב', own)).toBeUndefined()
    // מי שהקליד את השם המלא של בית עסק קיים, עם האסמכתא, התכוון אליו
    for (const alias of ['משלוחי ערב 9310077', 'משלוחי ערב']) {
      expect(storeNamed(payees, alias, own)?.key).toBe(key('משלוחי ערב 8840121'))
      expect(stores(rows, withStoreRule(rules, payees, key('גן ילדים'), { alias }))).toHaveLength(3)
    }
  })

  it('שם קצר שלא נחתך לא נבלע בשם ארוך', () => {
    expect(stores([tx('פיצה'), tx('פיצה רומא מרכז')])).toHaveLength(2)
    // מה שהוקלד ביד לא נחתך באף בנק
    expect(stores([tx('בית מרקחת הדר', '2026-10-01', { manual: true }), tx('בית מרקחת הדר צפון')])).toHaveLength(2)
  })
})

describe('באילו שמות הוא מגיע', () => {
  const others = (list: Transaction[], rules: MerchantRule[] = []) => otherNames(groupPayees(list, rules).get(list[0].merchantKey))

  it('שם אחר נאמר, ושם שהבנק רק חתך לא', () => {
    const full = 'מבטח הדרך-ביטוח עסק'
    expect(others([tx(full), tx(full.slice(0, 14))])).toEqual([])
    expect(others([tx('עיריית אלון - ארנונה', '2026-10-01'), tx('עיריית אלון - ארנונה', '2026-08-01'), tx('עירית אלון מיסים')])).toEqual(['עירית אלון מיסים'])
  })

  it('השם שמוצג הוא הראשון, ונשאר בית העסק גם אחרי שהוותיק הופרד ממנו', () => {
    const list = [tx('עירית אלון מיסים', '2026-02-01'), tx('עיריית אלון - ארנונה', '2026-04-01'), tx('עיריית אלון - ארנונה', '2026-06-01')]
    const payee = groupPayees(list, []).get(list[0].merchantKey)!
    expect(payee.key).toBe(key('עירית אלון מיסים'))
    expect(bankNames(payee).map((n) => n.name)).toEqual(['עיריית אלון - ארנונה', 'עירית אלון מיסים'])
    const home = homeKey(payee)
    const apart = groupPayees(list, splitNames([], payee, [key('עירית אלון מיסים')]))
    expect(apart.get(home)).toMatchObject({ key: home, name: 'עיריית אלון - ארנונה' })
    expect(apart.get(payee.key)).toMatchObject({ name: 'עירית אלון מיסים' })
  })

  it('כשנתתם שם, השם מהבנק הוא האחר', () => {
    expect(others([tx('א.ב. שיווק')], [rule('א.ב. שיווק', { alias: 'המוסך' })])).toEqual(['א.ב. שיווק'])
    expect(others([tx('א.ב. שיווק')])).toEqual([])
  })
})

describe('מה שנקבע ביד', () => {
  const rows = [tx('עירית אלון מיסים', '2026-08-01'), tx('עירית אלון ארנונה', '2026-10-01'), tx('עירית אלון', '2026-09-01')]
  const payeesOf = (rules: MerchantRule[]) => groupPayees(rows, rules)

  const before = payeesOf([])
  const [tax, city] = [before.get(key('עירית אלון מיסים'))!, before.get(key('עירית אלון'))!]

  it('"אותו בית עסק" מאחד, וביטול מחזיר בדיוק למה שהיה', () => {
    const joined = answerSame([], tax, city, true)
    expect(stores(rows, joined)).toHaveLength(1)
    expect(answerSame(joined, tax, city, undefined)).toEqual([])
  })

  it('"לא" משאיר אותם נפרדים, וכתיב נוסף של אותו שם עדיין מצטרף', () => {
    const apart = answerSame(answerSame([], tax, city, true), tax, city, false)
    expect(stores(rows, apart)).toHaveLength(2)
    expect(stores([...rows, tx('עיריית אלון')], apart)).toHaveLength(2)
  })

  it('שם שלישי שצורף אחרי התשובה נשאר עם מי שצורף אליו, גם כשהתשובה משתנה', () => {
    const list = [tx('מבטח הדרך רכב', '2026-08-01'), tx('מבטח הדרך בריאות', '2026-09-01'), tx('מבטח הדרך דירה', '2026-10-01')]
    const of = (rules: MerchantRule[], name: string) => groupPayees(list, rules).get(key(name))!
    const [car, health] = [of([], 'מבטח הדרך רכב'), of([], 'מבטח הדרך בריאות')]
    const same = answerSame([], car, health, true)
    const three = joinStores(same, of(same, 'מבטח הדרך רכב'), of(same, 'מבטח הדרך דירה'))
    expect(stores(list, three)).toHaveLength(1)
    for (const changed of [undefined, false]) {
      expect(stores(list, answerSame(three, car, health, changed))).toEqual([['מבטח הדרך דירה', 'מבטח הדרך רכב'], ['מבטח הדרך בריאות']])
    }
    // וגם כשהוא צורף לשני, אחרי "שניים שונים"
    const apart = answerSame([], car, health, false)
    const joined = joinStores(apart, of(apart, 'מבטח הדרך בריאות'), of(apart, 'מבטח הדרך דירה'))
    expect(stores(list, answerSame(joined, car, health, undefined))).toEqual([['מבטח הדרך רכב'], ['מבטח הדרך בריאות', 'מבטח הדרך דירה']])
    expect(stores(list, answerSame(joined, car, health, true))).toHaveLength(1)
  })

  it('שם שהופרד לא חוזר לבד, והכינוי המשותף נשאר אצל הקבוצה', () => {
    const named = withStoreRule([], payeesOf([]), key('עירית אלון מיסים'), { alias: 'ארנונה' })
    const payee = payeesOf(named).get(key('עירית אלון מיסים'))!
    expect(payee.names).toHaveLength(2)
    const split = payeesOf(splitNames(named, payee, [key('עירית אלון ארנונה')]))
    expect(split.get(key('עירית אלון מיסים'))!.name).toBe('ארנונה')
    expect(split.get(key('עירית אלון ארנונה'))!.name).toBe('עירית אלון ארנונה')
  })

  it('גם השם שהקבוצה נקראת על שמו יכול לצאת ממנה', () => {
    const joined = joinStores([], tax, city)
    const payee = payeesOf(joined).get(key('עירית אלון'))!
    const split = splitNames(joined, payee, [payee.store!])
    expect(stores(rows, split).map((names) => names.length).sort()).toEqual([1, 2])
  })
})

describe('הגדרות של בית עסק', () => {
  const rows = [tx('עירית אלון מיסים', '2026-08-01'), tx('עירית אלון ארנונה', '2026-10-01'), tx('גן ילדים', '2026-10-02')]

  it('הגדרה נשמרת על כל השמות, ונמחקת מכולם', () => {
    const payees = groupPayees(rows, [])
    const set = withStoreRule([], payees, payees.get(key('עירית אלון ארנונה'))!.key, { frequency: 'bimonthly' })
    expect(set.map((r) => r.frequency)).toEqual(['bimonthly', 'bimonthly'])
    expect(groupPayees(rows, set).get(key('עירית אלון ארנונה'))!.rule.frequency).toBe('bimonthly')
    const cleared = withStoreRule(set, groupPayees(rows, set), key('עירית אלון מיסים'), { frequency: undefined })
    expect(groupPayees(rows, cleared).get(key('עירית אלון ארנונה'))!.rule.frequency).toBeUndefined()
  })

  it('מי שקיבל שם של בית עסק קיים מצטרף אליו, עם ההגדרות שלו', () => {
    const rules = [
      rule('עירית אלון ארנונה', { alias: 'ארנונה', category: 'housing', frequency: 'bimonthly' }),
      rule('גן ילדים', { category: 'kids', store: key('גן ילדים') }),
    ]
    const after = withStoreRule(rules, groupPayees(rows, rules), key('גן ילדים'), { alias: 'ארנונה' })
    expect(stores(rows, after)).toHaveLength(1)
    expect(after.find((r) => r.merchantKey === key('גן ילדים'))).toMatchObject({ category: 'housing', frequency: 'bimonthly' })
  })

  it('הגדרה שנמחקה לא משאירה אחריה שורה ריקה, ובית עסק נספר פעם אחת', () => {
    const payees = groupPayees(rows, [])
    const set = withStoreRule([], payees, key('עירית אלון מיסים'), { category: 'housing' })
    expect(classifiedStores(groupPayees(rows, set))).toBe(1)
    expect(withStoreRule(set, groupPayees(rows, set), key('עירית אלון מיסים'), { category: undefined })).toEqual([])
  })

  it('"לא קבוע" על שם אחד לא מוחק תדירות של אחר', () => {
    const rules = [rule('עירית אלון ארנונה', { frequency: 'oneoff' }), rule('עירית אלון מיסים', { frequency: 'bimonthly' })]
    expect(groupPayees(rows, rules).get(key('עירית אלון ארנונה'))!.rule.frequency).toBe('bimonthly')
  })

  it('שם שלא אמר כלום מקבל את הקטגוריה שהשם האחר אמר. תשלום שהוקלד ביד נשאר כפי שהוקלד', () => {
    const silent = { category: FALLBACK_CATEGORY, necessity: 'semi' } as const
    const list = [
      tx('עירית אלון ארנונה', '2026-08-01'),
      tx('עירית אלון מיסים', '2026-10-01', silent),
      tx('עירית אלון מיסים', '2026-11-01', { ...silent, manual: true }),
    ]
    const shown = applyPayees(list, groupPayees(list, []))
    expect(shown.map((t) => [t.category, t.necessity])).toEqual([
      ['housing', 'mandatory'],
      ['housing', 'mandatory'],
      [FALLBACK_CATEGORY, 'semi'],
    ])
  })

  it('עסקה שאין מה לשנות בה נשארת אותו אובייקט', () => {
    expect(applyPayees(rows, groupPayees(rows, []))[2]).toBe(rows[2])
  })
})

describe('הערות והחלטות שנשמרו לפני שהשמות אוחדו', () => {
  it('עוברות לבית העסק המאוחד', () => {
    const rows = [tx('עירית אלון מיסים', '2026-08-01'), tx('עירית אלון ארנונה', '2026-10-01')]
    const payees = groupPayees(rows, [])
    const home = key('עירית אלון מיסים')
    const notes = [
      { merchantKey: key('עירית אלון ארנונה') },
      { ref: `cancel:${key('עירית אלון ארנונה')}` },
      { ref: 'habit:dining' },
    ]
    expect(notesOnPayees(notes, payees)).toEqual([{ merchantKey: home }, { ref: `cancel:${home}` }, { ref: 'habit:dining' }])
  })
})

describe('אולי אותו בית עסק', () => {
  it('דומים מספיק כדי לשאול, ולא מספיק כדי לאחד', () => {
    expect(looksAlike('עירית אלון', 'עירית אלון ארנונה')).toBe(true)
    expect(looksAlike('מבטח הדרך רכב', 'מבטח הדרך דירה')).toBe(true)
    expect(looksAlike('סלולר אחד', 'סלולר אחד עסקים')).toBe(true)
    // מילה כללית משותפת אינה סימן
    expect(looksAlike('קופת חולים צפון', 'קופת חולים דרום')).toBe(false)
    expect(looksAlike('חברת המים', 'חברת החשמל')).toBe(false)
    expect(looksAlike('עירית אלון', 'עירית ברוש')).toBe(false)
  })

  it('שואלים פעם אחת על כל זוג, רק באותה קטגוריה, ולא על מה שכבר נענה', () => {
    const rows = [tx('מבטח הדרך רכב'), tx('מבטח הדרך דירה'), tx('מבטח הדרך חיים'), tx('מבטח הדרך מתנות', '2026-10-01', { category: 'shopping' })]
    const ask = (rules: MerchantRule[]) => similarStores(rows, groupPayees(rows, rules)).map(([a, b]) => [a.merchant, b.merchant])
    expect(ask([])).toEqual([['מבטח הדרך רכב', 'מבטח הדרך דירה']])
    const [car, home] = ['מבטח הדרך רכב', 'מבטח הדרך דירה'].map((n) => groupPayees(rows, []).get(key(n))!)
    const no = answerSame([], car, home, false)
    expect(ask(no)).toEqual([['מבטח הדרך רכב', 'מבטח הדרך חיים']])
  })
})
