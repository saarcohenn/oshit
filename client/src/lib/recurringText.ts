import type { Frequency } from '../types'
import { ils, ilsExact, monthLabel } from './format'
import { frequencyInText } from './frequency'
import { isolate, tr, trf } from './i18n'
import { otherNames, type Payee } from './payee'
import type { MaybeRecurring, Recurring } from './recurring'

/** למה החיוב נחשב קבוע — התשובה ל"מאיפה האפליקציה לקחה את זה" */
export function basisText(r: Recurring): string {
  if (r.basis === 'user') return tr('לפי מה שסימנתם')
  if (r.basis === 'standing_order') return tr('הוראת קבע, לפי חברת האשראי')
  if (r.mixed) return tr('כמה חיובים, כל אחד במרווח אחר')
  const freq = frequencyInText(r.frequency)
  if (r.rise) return trf('מגיע {freq}, והתייקר מ-{from} ל-{to}', { freq, from: ils(r.rise.from), to: ils(r.rise.to) })
  return r.steady ? trf('אותו סכום {freq}', { freq }) : trf('מגיע {freq}, בסכום משתנה', { freq })
}

/** כמה יורד בכל פעם, כשזה לא כל חודש: "900 ₪ כל חודשיים". בלי זה העלות בחודש לא מוכרת מהדוח */
export function perChargeText(amount: number, frequency: Frequency): string | undefined {
  if (frequency === 'monthly') return undefined
  return `${ils(amount)} ${frequencyInText(frequency)}`
}

const NAMES_SHOWN = 3

/** באילו שמות בית העסק מגיע מהבנק, כשזה לא השם שמוצג */
export function namesText(payee: Payee | undefined): string | undefined {
  const others = otherNames(payee)
  if (!others.length) return undefined
  const shown = others.slice(0, NAMES_SHOWN).map(isolate)
  if (others.length > NAMES_SHOWN) shown.push(trf('ועוד {n}', { n: others.length - NAMES_SHOWN }))
  const names = shown.join(', ')
  return payee!.rule.alias ? trf('בבנק: {name}', { name: names }) : trf('כולל {names}', { names })
}

/**
 * ממתי ועד מתי. פעם הופיעה כאן רשימה של כל החודשים, והיא רק גדלה: מי שמגיע כל חודשיים
 * מאפריל ועד היום לא צריך עשר תוויות כדי לומר את זה.
 */
export function periodText({ months, ended }: { months: string[]; ended?: boolean }): string {
  const from = monthLabel(months[0])
  if (months.length === 1) return ended ? trf('פעם אחת, ב{month}', { month: from }) : trf('מאז {month}', { month: from })
  return ended ? trf('מ{from} ועד {to}', { from, to: monthLabel(months[months.length - 1]) }) : trf('מ{from} ועד היום', { from })
}

/** למה זה נראה קבוע, ומה חסר כדי לדעת */
export function maybeText(m: MaybeRecurring): string {
  const freq = frequencyInText(m.frequency)
  switch (m.reason) {
    case 'few':
      return trf('אותו סכום {freq}, אבל רק פעמיים עד עכשיו', { freq })
    case 'gap':
      return trf('אותו סכום {freq}, אבל חסר חיוב באמצע', { freq })
    case 'varies':
      return trf('מגיע {freq}, בסכום משתנה', { freq })
    case 'among':
      return trf('{sum} חוזר {freq}, לצד קניות אחרות', { sum: ilsExact(m.amount), freq })
    case 'new':
      return tr('חדש, ובקטגוריה שהיא בדרך כלל חיוב קבוע')
  }
}
