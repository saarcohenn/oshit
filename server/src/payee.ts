/**
 * מי גבה את הכסף — עותק של הכללים ב-client/src/lib/payee.ts, בלי מה שנחוץ רק למסך.
 *
 * אותו גוף מגיע מהבנק ומחברת האשראי בכמה שמות, והמסכים מראים אותו כבית עסק אחד. בלי
 * אותם כללים כאן, הסוכנים היו מדווחים על "בית עסק חדש" שהוא רק כתיב אחר של ישן.
 *
 * ‏payee.test.ts מריץ את שני העותקים על אותם נתונים מומצאים, ונכשל כשהם לא מסכימים.
 * ההסבר לכל כלל נמצא אצל הלקוח.
 */

interface Tx {
  merchant: string
  merchantKey: string
  date: string
  category: string
  manual?: boolean
  sightings?: Array<{ format: string }>
}

interface Rule {
  merchantKey: string
  category?: string
  alias?: string
  store?: string
}

export interface Payee {
  /** המפתח שכל העסקאות שלו מקבלות */
  key: string
  /** הקטגוריה שנבחרה ביד */
  category?: string
  /** הקטגוריה שאחד השמות אמר, בשביל שם שלא אמר כלום */
  known?: string
}

const UNKNOWN = 'other'
const NOISE = /^(?:בעמ|בע|הוק|לישראל|ltd|inc|llc)$/
const REFERENCE = /^\d{5,}$/
const COUNCIL = new Set(['עירית', 'עיריה', 'מועצה', 'מועצת'])
const LOCAL_TAX = new Set(['ארנונה', 'מיסים', 'מסים', 'גביה', 'גבית'])
const OFFICE = new Set(['אגף', 'מחלקת', 'מחלקה', 'תשלום', 'תשלומי', 'תשלומים', 'חיוב', 'חשבון'])

const normalize = (name: string) => name.toLowerCase().replace(/[?*"'׳״]/g, '').replace(/\s+/g, ' ').trim()

function words(name: string, given = false): string[] {
  const all = normalize(name)
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/הוראת קבע|(^|\s)בע מ(?=\s|$)/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((word, i) => {
      const plain = word.replace(/יי/g, 'י').replace(/וו/g, 'ו')
      return i > 0 && plain.length >= 4 ? plain.replace(/^ה/, '') : plain
    })
  const telling = all.filter((word) => !NOISE.test(word) && (given || !REFERENCE.test(word)))
  return telling.length ? telling : all
}

/** שני שמות עם אותו מפתח הם אותו גוף */
export const payeeKey = (name: string) => keyOf(words(name), name)
/** המפתח של שם שהמשתמש נתן. שם מספר ארוך הוא חלק מהשם, ולא אסמכתא */
const givenKey = (name: string) => keyOf(words(name, true), name)

function keyOf(list: string[], name: string): string {
  const council = list.some((w) => COUNCIL.has(w))
  if (!list.includes('ארנונה') && !(council && list.some((w) => LOCAL_TAX.has(w)))) {
    return list.join(' ') || normalize(name)
  }
  return ['ארנונה', ...list.filter((w) => !LOCAL_TAX.has(w) && !COUNCIL.has(w) && !OFFICE.has(w))].join(' ')
}

interface Raw {
  merchantKey: string
  name: string
  plain: string
  count: number
  first: string
  last: string
  typed: boolean
  whole?: boolean
  rule: Partial<Rule>
  known?: { date: string; category: string }
}

const only = <T>(set: Set<T> | undefined): T | undefined => (set?.size === 1 ? [...set][0] : undefined)

function addTo<K, V>(map: Map<K, Set<V>>, key: K, value: V) {
  const set = map.get(key)
  if (set) set.add(value)
  else map.set(key, new Set([value]))
}

const isCutName = (name: string) => name.length === 13 || name.length === 14

const continues = (longer: string, short: string, name: string) =>
  longer.length > short.length && longer.startsWith(short) && (name.length === 14 || longer[short.length] === ' ')

function fullNames(cut: Raw, list: Raw[], bankOf: Map<Raw, string>): Raw[] {
  const exact = list.filter((o) => continues(o.merchantKey, cut.merchantKey, cut.name))
  if (exact.length) return exact
  if (list.some((o) => o !== cut && bankOf.get(o) === bankOf.get(cut))) return []
  return list.filter((o) => continues(o.plain, cut.plain, cut.name))
}

const hasWholeName = ({ sightings = [] }: Tx) =>
  sightings.some((s) => s.format === 'cal') && !sightings.some((s) => s.format === 'unknown')

function collect(transactions: Tx[], rules: Rule[]): Raw[] {
  const ruleOf = new Map(rules.map((r) => [r.merchantKey, r]))
  const raws = new Map<string, Raw>()
  for (const t of transactions) {
    let raw = raws.get(t.merchantKey)
    if (!raw) {
      raw = {
        merchantKey: t.merchantKey,
        name: t.merchant,
        plain: '',
        count: 0,
        first: t.date,
        last: t.date,
        typed: true,
        rule: ruleOf.get(t.merchantKey) ?? {},
      }
      raws.set(t.merchantKey, raw)
    }
    raw.count++
    if (t.merchant.length > raw.name.length) raw.name = t.merchant
    if (t.date < raw.first) raw.first = t.date
    if (t.date > raw.last) raw.last = t.date
    if (t.manual) continue
    raw.typed = false
    if (hasWholeName(t)) raw.whole = true
    if (t.category !== UNKNOWN && t.date >= (raw.known?.date ?? '')) raw.known = { date: t.date, category: t.category }
  }
  for (const rule of rules) {
    const { merchantKey } = rule
    if (raws.has(merchantKey)) continue
    raws.set(merchantKey, { merchantKey, name: merchantKey, plain: '', count: 0, first: '9999', last: '', typed: false, rule })
  }
  for (const raw of raws.values()) raw.plain = words(raw.name).join(' ')
  return [...raws.values()]
}

/** ממפתח של כל שם אל בית העסק שהוא שייך אליו */
export function groupPayees(transactions: Tx[], rules: Rule[]): Map<string, Payee> {
  const list = collect(transactions, rules)

  const bankOf = new Map(list.map((r) => [r, payeeKey(r.name)]))
  const cut = list.filter((r) => !r.typed && !r.whole && isCutName(r.name)).sort((a, b) => b.merchantKey.length - a.merchantKey.length)
  for (const r of cut) {
    const full = only(new Set(fullNames(r, list, bankOf).map((o) => bankOf.get(o)!)))
    if (full) bankOf.set(r, full)
  }

  const called = new Map(list.filter((r) => !r.rule.alias).map((r) => [givenKey(r.name), bankOf.get(r)!]))
  const givenId = (alias: string) => called.get(givenKey(alias)) ?? givenKey(alias)
  const given = new Map<string, Set<string>>()
  for (const r of list) if (r.rule.alias) addTo(given, bankOf.get(r)!, givenId(r.rule.alias))
  const idOf = (r: Raw) => (r.rule.alias ? givenId(r.rule.alias) : (only(given.get(bankOf.get(r)!)) ?? bankOf.get(r)!))

  const stores = new Map<string, Set<string>>()
  for (const r of list) if (r.rule.store) addTo(stores, idOf(r), r.rule.store)

  const groups = new Map<string, Raw[]>()
  for (const r of list) {
    const store = r.rule.store ?? only(stores.get(idOf(r)))
    const id = store ? `store:${store}` : `name:${idOf(r)}`
    groups.set(id, [...(groups.get(id) ?? []), r])
  }

  const result = new Map<string, Payee>()
  for (const members of groups.values()) {
    members.sort((a, b) => b.last.localeCompare(a.last) || b.count - a.count || (a.merchantKey < b.merchantKey ? -1 : 1))
    const earliest = members.reduce((a, b) =>
      b.first < a.first || (b.first === a.first && b.merchantKey < a.merchantKey) ? b : a,
    )
    const known = members
      .map((m) => m.known)
      .filter((k) => k !== undefined)
      .sort((a, b) => b.date.localeCompare(a.date))[0]
    const payee: Payee = {
      key: earliest.merchantKey,
      category: members.map((m) => m.rule.category).find(Boolean),
      known: members.length > 1 ? known?.category : undefined,
    }
    for (const m of members) result.set(m.merchantKey, payee)
  }
  return result
}

/** העסקאות עם המפתח והקטגוריה שהמסכים מציגים. השם נשאר זה שהבנק שלח */
export function applyPayees<T extends Tx>(transactions: T[], payees: Map<string, Payee>): T[] {
  return transactions.map((t) => {
    const payee = payees.get(t.merchantKey)
    if (!payee) return t
    const guess = payee.known && !t.manual && t.category === UNKNOWN ? payee.known : t.category
    return { ...t, merchantKey: payee.key, category: payee.category ?? guess }
  })
}
