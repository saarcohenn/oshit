import type { CategoryId, MerchantRule, Necessity, Transaction } from '../types'
import { normalizeMerchant } from './merchant'

/**
 * מי גבה את הכסף.
 *
 * אותו גוף מגיע בכמה שמות: הבנק מקצר ל-14 תווים וחברת האשראי לא, פעם כתוב "עיריית"
 * ופעם "עירית", ולפעמים נתתם שם לאחד מהם בלבד. כל שם נספר לחוד, ולכן חיוב אחד נראה
 * כמו שניים שכל אחד מהם מגיע במרווח אחר. כאן השמות של אותו גוף נהיים בית עסק אחד.
 *
 * הכלל הוא השם: אותו שם הוא אותו בית עסק. לכן אפשר גם לאחד ביד, בנתינת אותו שם, ומה
 * שנקבע ביד (MerchantRule.store) גובר על מה שנראה דומה.
 *
 * השרת מחזיק עותק של הכללים (server/src/payee.ts), כדי שהסוכנים יראו את אותם בתי עסק.
 * ‏server/src/payee.test.ts מריץ את שניהם על אותם נתונים ונכשל כשהם לא מסכימים.
 */

export type StorePatch = Partial<Omit<MerchantRule, 'merchantKey'>>

export interface StoreName {
  merchantKey: string
  /** השם כפי שהגיע מהבנק או מחברת האשראי */
  name: string
  /** בכמה עסקאות הוא הופיע. 0 = נשארה ממנו רק הגדרה, כי קובץ אחר השלים את השם */
  count: number
}

export interface Payee {
  /** המפתח שכל העסקאות שלו מקבלות. של השם שהופיע ראשון, ולכן הוא יציב מייבוא לייבוא */
  key: string
  /** השם שמוצג */
  name: string
  /** השם שהיה מוצג בלי שם שנתתם */
  bankName: string
  /** כל השמות שלו, ומי שחויב אחרון קודם */
  names: StoreName[]
  /** ההגדרות שלכם, מאוחדות מכל השמות */
  rule: StorePatch
  /** הסימון שמחבר את השמות כשקבעתם אותם ביד. ריק = חוברו לפי השם */
  store?: string
  /** הקטגוריה שאחד השמות אמר, בשביל שם שלא אמר כלום */
  known?: { category: CategoryId; necessity: Necessity }
}

/** הקטגוריה של מי ששמו לא אמר לאן הוא שייך. זהה ל-FALLBACK_CATEGORY */
const UNKNOWN = 'other'

/** הבנק חותך ב-14 תווים, וכשהאחרון הוא רווח נשארים 13 */
export const isCutName = (name: string) => name.length === 13 || name.length === 14

/** מילים שלא אומרות מי זה: סיומת של חברה והוראת קבע */
const NOISE = /^(?:בעמ|בע|הוק|לישראל|ltd|inc|llc)$/
/** מספר ארוך בשם מהבנק הוא אסמכתא, והוא אחר בכל חיוב */
const REFERENCE = /^\d{5,}$/
const COUNCIL = new Set(['עירית', 'עיריה', 'מועצה', 'מועצת'])
/** כך רשויות מקומיות קוראות לאותו חשבון */
const LOCAL_TAX = new Set(['ארנונה', 'מיסים', 'מסים', 'גביה', 'גבית'])
const OFFICE = new Set(['אגף', 'מחלקת', 'מחלקה', 'תשלום', 'תשלומי', 'תשלומים', 'חיוב', 'חשבון'])

/** המילים של השם, בכתיב אחיד ובלי מה שמשתנה ממקור למקור */
function words(name: string, given = false): string[] {
  const all = normalizeMerchant(name)
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/הוראת קבע|(^|\s)בע מ(?=\s|$)/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((word, i) => {
      const plain = word.replace(/יי/g, 'י').replace(/וו/g, 'ו')
      // "חברת חשמל" היא "חברת החשמל". המילה הראשונה נשארת שלמה: "הדר" אינה "דר"
      return i > 0 && plain.length >= 4 ? plain.replace(/^ה/, '') : plain
    })
  const telling = all.filter((word) => !NOISE.test(word) && (given || !REFERENCE.test(word)))
  return telling.length ? telling : all
}

/** שני שמות עם אותו מפתח הם אותו גוף */
export const payeeKey = (name: string) => keyOf(words(name), name)

/** המפתח של שם שנתתם. כאן מספר ארוך הוא חלק מהשם: "ביטוח רכב 1234567" אינו "ביטוח רכב 7654321" */
const givenKey = (name: string) => keyOf(words(name, true), name)

function keyOf(list: string[], name: string): string {
  const council = list.some((w) => COUNCIL.has(w))
  if (!list.includes('ארנונה') && !(council && list.some((w) => LOCAL_TAX.has(w)))) {
    return list.join(' ') || normalizeMerchant(name)
  }
  // "עירית אלון מיסים", "עיריית אלון - ארנונה" ו"ארנונה אלון" הם אותו חשבון
  return ['ארנונה', ...list.filter((w) => !LOCAL_TAX.has(w) && !COUNCIL.has(w) && !OFFICE.has(w))].join(' ')
}

/** מילים שמשותפות להרבה גופים, ולכן לבדן אינן סימן לאותו אחד */
const GENERIC = new Set([
  ...COUNCIL, ...OFFICE, 'חברת', 'קופת', 'חולים', 'ביטוח', 'בנק', 'קרן', 'משרד', 'רשות', 'ועד', 'בית', 'מרכז', 'קבוצת', 'שירותי', 'paypal', 'google', 'apple',
])

/**
 * שמות שנראים כמו אותו גוף, אבל לא מספיק כדי לאחד בלי לשאול: "עירית אלון" מול "עירית
 * אלון ארנונה", או שתי פוליסות אצל אותו מבטח.
 */
export function looksAlike(a: string, b: string): boolean {
  const first = new Set(words(a))
  const second = new Set(words(b))
  const shared = [...first].filter((w) => second.has(w))
  if (!shared.some((w) => w.length >= 3 && !GENERIC.has(w))) return false
  return shared.length >= 2 || shared.length === Math.min(first.size, second.size)
}

interface Raw extends StoreName {
  /** המילים של השם, מחוברות */
  plain: string
  first: string
  last: string
  /** הופיע רק בתשלומים שהוקלדו ביד, ולכן אף בנק לא חתך אותו */
  typed: boolean
  /** הגיע מקובץ של חברת האשראי, והיא לא חותכת שמות */
  whole?: boolean
  rule: StorePatch
  known?: { date: string; category: CategoryId; necessity: Necessity }
}

function addTo<K, V>(map: Map<K, Set<V>>, key: K, value: V) {
  const set = map.get(key)
  if (set) set.add(value)
  else map.set(key, new Set([value]))
}

const only = <T,>(set: Set<T> | undefined): T | undefined => (set?.size === 1 ? [...set][0] : undefined)

/** האם השם הארוך הוא המשך של הקצר. 13 תווים נחתכו ברווח, ולכן שם ההמשך הוא מילה חדשה */
function continues(longer: string, short: string, name: string): boolean {
  return longer.length > short.length && longer.startsWith(short) && (name.length === 14 || longer[short.length] === ' ')
}

/** השמות המלאים שהשם שנחתך יכול להיות תחילתם. כתיב אחר נבדק רק כשאין התאמה מדויקת */
function fullNames(cut: Raw, list: Raw[], bankOf: Map<Raw, string>): Raw[] {
  const exact = list.filter((o) => continues(o.merchantKey, cut.merchantKey, cut.name))
  if (exact.length) return exact
  if (list.some((o) => o !== cut && bankOf.get(o) === bankOf.get(cut))) return []
  return list.filter((o) => continues(o.plain, cut.plain, cut.name))
}

/**
 * האם השם של העסקה שלם. חברת האשראי לא חותכת, אבל עסקה ותיקה, מלפני שנרשם מאיזה קובץ
 * היא הגיעה, יכולה להחזיק את השם הקצר של הבנק גם אחרי שחברת האשראי ראתה אותה.
 */
const hasWholeName = ({ sightings = [] }: Transaction) =>
  sightings.some((s) => s.format === 'cal') && !sightings.some((s) => s.format === 'unknown')

/** כל השמות שמופיעים בעסקאות, ואיתם שמות שנשארה מהם רק הגדרה */
function collect(transactions: Transaction[], rules: MerchantRule[]): Raw[] {
  const ruleOf = new Map(rules.map((r) => [r.merchantKey, r]))
  const raws = new Map<string, Raw>()
  for (const t of transactions) {
    let raw = raws.get(t.merchantKey)
    if (!raw) {
      raw = { merchantKey: t.merchantKey, name: t.merchant, plain: '', count: 0, first: t.date, last: t.date, typed: true, rule: ruleOf.get(t.merchantKey) ?? {} }
      raws.set(t.merchantKey, raw)
    }
    raw.count++
    // קובץ אחר כבר השלים את השם שנחתך
    if (t.merchant.length > raw.name.length) raw.name = t.merchant
    if (t.date < raw.first) raw.first = t.date
    if (t.date > raw.last) raw.last = t.date
    if (t.manual) continue
    raw.typed = false
    if (hasWholeName(t)) raw.whole = true
    if (t.category !== UNKNOWN && t.date >= (raw.known?.date ?? '')) {
      raw.known = { date: t.date, category: t.category, necessity: t.necessity }
    }
  }
  // כשקובץ אחר השלים שם שנחתך, מה שהגדרתם נשאר על השם הישן וצריך להמשיך לחול
  for (const rule of rules) {
    const { merchantKey } = rule
    if (raws.has(merchantKey)) continue
    raws.set(merchantKey, { merchantKey, name: merchantKey, plain: '', count: 0, first: '9999', last: '', typed: false, rule })
  }
  for (const raw of raws.values()) raw.plain = words(raw.name).join(' ')
  return [...raws.values()]
}

/**
 * השמות של כל הגופים: ממפתח של כל שם אל בית העסק שהוא שייך אליו.
 *
 * ‏1. שמות מהבנק שנכתבים אחרת אבל אומרים אותו דבר (payeeKey) הם אחד. שם שנחתך שייך לשם
 *    המלא שממשיך אותו, אם יש רק אחד כזה.
 * ‏2. שם שנתתם חל על כולם. שמות שונים שנתתם לשניים משאירים אותם נפרדים.
 * ‏3. מה שקבעתם ביד גובר על שניהם.
 */
export function groupPayees(transactions: Transaction[], rules: MerchantRule[]): Map<string, Payee> {
  const list = collect(transactions, rules)

  // מי זה לפי השם מהבנק. הארוך קודם, כי שם חתוך יכול להיות תחילתו של שם חתוך אחר
  const bankOf = new Map(list.map((r) => [r, payeeKey(r.name)]))
  const cut = list.filter((r) => !r.typed && !r.whole && isCutName(r.name)).sort((a, b) => b.merchantKey.length - a.merchantKey.length)
  for (const r of cut) {
    const full = only(new Set(fullNames(r, list, bankOf).map((o) => bankOf.get(o)!)))
    if (full) bankOf.set(r, full)
  }

  // ומי זה אחרי השמות שנתתם. מי שקיבל את השם המלא של בית עסק אחר מצטרף אליו, גם כשיש בו אסמכתא
  const called = new Map(list.filter((r) => !r.rule.alias).map((r) => [givenKey(r.name), bankOf.get(r)!]))
  const givenId = (alias: string) => called.get(givenKey(alias)) ?? givenKey(alias)
  const given = new Map<string, Set<string>>()
  for (const r of list) if (r.rule.alias) addTo(given, bankOf.get(r)!, givenId(r.rule.alias))
  const idOf = (r: Raw) => (r.rule.alias ? givenId(r.rule.alias) : (only(given.get(bankOf.get(r)!)) ?? bankOf.get(r)!))

  const stores = new Map<string, Set<string>>()
  for (const r of list) if (r.rule.store) addTo(stores, idOf(r), r.rule.store)

  const groups = new Map<string, { store?: string; members: Raw[] }>()
  for (const r of list) {
    const store = r.rule.store ?? only(stores.get(idOf(r)))
    const id = store ? `store:${store}` : `name:${idOf(r)}`
    const group = groups.get(id)
    if (group) group.members.push(r)
    else groups.set(id, { store, members: [r] })
  }

  const result = new Map<string, Payee>()
  for (const { store, members } of groups.values()) {
    members.sort((a, b) => b.last.localeCompare(a.last) || b.count - a.count || (a.merchantKey < b.merchantKey ? -1 : 1))
    const payee = describe(members, store)
    for (const m of members) result.set(m.merchantKey, payee)
  }
  return result
}

function describe(members: Raw[], store: string | undefined): Payee {
  const pick = <K extends keyof StorePatch>(field: K) => members.map((m) => m.rule[field]).find(Boolean)
  const frequencies = members.map((m) => m.rule.frequency).filter(Boolean)
  const rule: StorePatch = {
    alias: pick('alias'),
    category: pick('category'),
    necessity: pick('necessity'),
    // "לא קבוע" שסומן על שם אחד לא מוחק תדירות שסומנה על אחר
    frequency: frequencies.find((f) => f !== 'oneoff') ?? frequencies[0],
  }
  const earliest = members.reduce((a, b) =>
    b.first < a.first || (b.first === a.first && b.merchantKey < a.merchantKey) ? b : a,
  )
  const shown = members.some((m) => m.count) ? members.filter((m) => m.count) : members
  // שם שנחתך מוצג רק כשאין שלם
  const whole = shown.filter((m) => !(isCutName(m.name) && shown.some((o) => continues(o.plain, m.plain, m.name))))
  const common = (whole.length ? whole : shown).reduce((a, b) => (b.count > a.count ? b : a))
  const known = members
    .map((m) => m.known)
    .filter((k) => k !== undefined)
    .sort((a, b) => b.date.localeCompare(a.date))[0]
  return {
    key: earliest.merchantKey,
    name: rule.alias || common.name,
    bankName: common.name,
    names: members.map(({ merchantKey, name, count }) => ({ merchantKey, name, count })),
    rule,
    store,
    known: members.length > 1 && known ? { category: known.category, necessity: known.necessity } : undefined,
  }
}

/** העסקאות כפי שהמסכים רואים אותן: מפתח אחד, שם אחד וההגדרות שלכם לכל בית עסק */
export function applyPayees(transactions: Transaction[], payees: Map<string, Payee>): Transaction[] {
  return transactions.map((t) => {
    const payee = payees.get(t.merchantKey)
    if (!payee) return t
    const { rule, known } = payee
    const guess = known && !t.manual && t.category === UNKNOWN ? known : t
    if (payee.key === t.merchantKey && payee.name === t.merchant && !rule.category && !rule.necessity && guess === t) return t
    return {
      ...t,
      merchantKey: payee.key,
      merchant: payee.name,
      bankName: payee.name === t.merchant ? undefined : t.merchant,
      category: rule.category ?? guess.category,
      necessity: rule.necessity ?? guess.necessity,
    }
  })
}

/* ---------- השמות, למסך ---------- */

export interface BankName {
  name: string
  keys: string[]
  count: number
}

/** השמות שהופיעו בעסקאות, כל אחד פעם אחת. השם שמוצג ראשון, ואחריו לפי החיוב האחרון */
export function bankNames(payee: Payee): BankName[] {
  const byName = new Map<string, BankName>()
  const seen = payee.names.filter((n) => n.count)
  for (const n of [...seen.filter((s) => s.name === payee.bankName), ...seen.filter((s) => s.name !== payee.bankName)]) {
    const entry = byName.get(n.name)
    if (entry) {
      entry.keys.push(n.merchantKey)
      entry.count += n.count
    } else byName.set(n.name, { name: n.name, keys: [n.merchantKey], count: n.count })
  }
  return [...byName.values()]
}

/**
 * המפתח של השם שמוצג. חלון שנפתח על בית עסק נשאר איתו גם אחרי שמפרידים ממנו שם אחר,
 * ואז המפתח של בית העסק עצמו יכול להתחלף.
 */
export const homeKey = (payee: Payee): string => bankNames(payee)[0]?.keys[0] ?? payee.key

/** שמות מהבנק שאינם השם שמוצג. שם שנחתך לא אומר כלום כשהשלם כבר כאן */
export function otherNames(payee: Payee | undefined): string[] {
  if (!payee) return []
  const names = bankNames(payee).map((n) => n.name)
  const isPart = (name: string) => isCutName(name) && names.some((o) => o !== name && o.startsWith(name))
  return names.filter((name) => name !== payee.name && !isPart(name))
}

/** כמה בתי עסק הגדרתם ביד, בלי לספור כל שם של אותו אחד */
export function classifiedStores(payees: Map<string, Payee>): number {
  return [...new Set(payees.values())].filter((p) => p.names.some((n) => n.count) && Object.values(p.rule).some(Boolean)).length
}

/* ---------- שינוי ---------- */

const keysOf = (payee: Payee) => payee.names.map((n) => n.merchantKey)

/** משנה את ההגדרות של כל השמות האלה. הגדרה שהתרוקנה יורדת מהרשימה */
function patchRules(rules: MerchantRule[], keys: string[], patch: StorePatch): MerchantRule[] {
  const known = new Set(rules.map((r) => r.merchantKey))
  return [
    ...rules.map((r) => (keys.includes(r.merchantKey) ? { ...r, ...patch } : r)),
    ...keys.filter((k) => !known.has(k)).map((merchantKey) => ({ merchantKey, ...patch })),
  ].filter(({ merchantKey: _key, ...settings }) => Object.values(settings).some(Boolean))
}

/**
 * שומר הגדרה לבית עסק, על כל השמות שלו: גם אם יופרדו, כל אחד יזכור אותה.
 *
 * שם שכבר יש לבית עסק אחר מאחד ביניהם, ומי שקיבל אותו מקבל גם את ההגדרות של הקיים.
 */
export function withStoreRule(
  rules: MerchantRule[],
  payees: Map<string, Payee>,
  merchantKey: string,
  patch: StorePatch,
): MerchantRule[] {
  const own = payees.get(merchantKey)
  const keys = own ? keysOf(own) : [merchantKey]
  const next = patchRules(rules, keys, patch)
  const target = patch.alias ? storeNamed(payees, patch.alias, own) : undefined
  if (!target) return next
  const { category, necessity, frequency } = target.rule
  return patchRules(next, keys, {
    store: target.store,
    ...(category ? { category } : {}),
    ...(necessity ? { necessity } : {}),
    ...(frequency ? { frequency } : {}),
  })
}

/** בית עסק אחר שכבר נקרא כך */
export function storeNamed(payees: Map<string, Payee>, name: string, except?: Payee): Payee | undefined {
  const wanted = givenKey(name)
  const isCalled = ({ rule, names }: Payee) =>
    rule.alias ? givenKey(rule.alias) === wanted : names.some((n) => payeeKey(n.name) === wanted || givenKey(n.name) === wanted)
  return [...payees.values()].find((p) => p !== except && p.names.some((n) => n.count) && isCalled(p))
}

/** אותו בית עסק: השמות של שניהם נספרים יחד מעכשיו, גם אם הם לא דומים */
export function joinStores(rules: MerchantRule[], a: Payee, b: Payee): MerchantRule[] {
  return patchRules(rules, [...keysOf(a), ...keysOf(b)], { store: a.store ?? a.key })
}

/**
 * התשובה ל"אותו בית עסק?" על שניים שעוד לא נקבעו ביד, כפי שהיו כשהשאלה נשאלה. "לא" מסמן
 * את השני כבית עסק שעומד לבדו, גם מול שמות דומים אחרים. ‏undefined = לבטל את התשובה.
 */
export function answerSame(rules: MerchantRule[], a: Payee, b: Payee, same: boolean | undefined): MerchantRule[] {
  const both = [...keysOf(a), ...keysOf(b)]
  // אחרי התשובה אפשר לצרף לאחד מהם שם שלישי. הוא נשאר איתו גם כשהתשובה משתנה
  const joinedTo = (payee: Payee) => {
    const store = rules.find((r) => r.store && keysOf(payee).includes(r.merchantKey))?.store
    return store && rules.some((r) => r.store === store && !both.includes(r.merchantKey)) ? store : undefined
  }
  const first = joinedTo(a)
  const second = joinedTo(b) === first ? undefined : joinedTo(b)
  const open = patchRules(rules, [...(first ? [] : keysOf(a)), ...(second ? [] : keysOf(b))], { store: undefined })
  if (same === undefined) return open
  return same
    ? patchRules(open, both, { store: first ?? second ?? a.key })
    : patchRules(open, keysOf(b), { store: second ?? b.key })
}

/** השמות האלה הם בית עסק אחר. שני הצדדים נקבעים ביד, כדי שהשם הדומה לא יאחד אותם שוב */
export function splitNames(rules: MerchantRule[], payee: Payee, keys: string[]): MerchantRule[] {
  const rest = keysOf(payee).filter((k) => !keys.includes(k))
  if (!rest.length) return rules
  const aliasOf = (key: string) => rules.find((r) => r.merchantKey === key)?.alias
  // כינוי שניתן לכולם יחד נשאר אצל הקבוצה. אחרת היו שני בתי עסק באותו שם
  const shared = keys.some((k) => aliasOf(k) && rest.some((r) => aliasOf(r) === aliasOf(k)))
  const store = payee.store && !keys.includes(payee.store) ? payee.store : rest[0]
  return patchRules(patchRules(rules, rest, { store }), keys, {
    store: keys[0],
    ...(shared ? { alias: undefined } : {}),
  })
}

/** מעביר הערות והחלטות של בתי עסק למפתח אחר */
export function moveNotes<N extends { merchantKey?: string; ref?: string }>(notes: N[], to: (key: string) => string): N[] {
  return notes.map((n) => {
    const merchantKey = n.merchantKey && to(n.merchantKey)
    // החלטה על הצעה שנוגעת לבית עסק היא cancel:<מפתח> או price:<מפתח>
    const ref = n.ref?.replace(/^(cancel|price):(.+)$/s, (_, kind, key) => `${kind}:${to(key)}`)
    return merchantKey === n.merchantKey && ref === n.ref ? n : { ...n, merchantKey, ref }
  })
}

/** ההערות שמצביעות על שם שנהיה חלק מבית עסק גדול יותר מצביעות עליו */
export const notesOnPayees = <N extends { merchantKey?: string; ref?: string }>(notes: N[], payees: Map<string, Payee>): N[] =>
  moveNotes(notes, (key) => payees.get(key)?.key ?? key)

/**
 * זוגות ברשימה שנראים כמו אותו גוף בשני שמות, ועוד לא ענו עליהם.
 * כל בית עסק מופיע בזוג אחד לכל היותר: תשובה אחת עשויה לענות גם על השאר.
 */
export function similarStores<T extends { merchantKey: string; category: CategoryId }>(
  list: T[],
  payees: Map<string, Payee>,
): Array<[T, T]> {
  const open = list.filter((item) => !payees.get(item.merchantKey)?.store)
  const namesOf = (item: T) => {
    const payee = payees.get(item.merchantKey)
    return payee ? [payee.name, ...bankNames(payee).map((n) => n.name)] : []
  }
  const taken = new Set<T>()
  const pairs: Array<[T, T]> = []
  for (const [i, a] of open.entries()) {
    if (taken.has(a)) continue
    const b = open
      .slice(i + 1)
      .find((o) => !taken.has(o) && o.category === a.category && namesOf(a).some((x) => namesOf(o).some((y) => looksAlike(x, y))))
    if (!b) continue
    taken.add(a).add(b)
    pairs.push([a, b])
  }
  return pairs
}
