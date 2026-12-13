import { ils, monthLabel, plural, shortDate } from './format'
import { frequencyInText } from './frequency'
import { isolate, tr, trf } from './i18n'
import type { IdeaKind, SavingIdea } from './savings'

/**
 * הניסוח של הצעות החיסכון, במקום אחד לכל התצוגות.
 *
 * המנוע (savings.ts) מחזיר מספרים בלבד. הכרטיס, הטבלה, הגרף וחלון הפירוט מציגים
 * את אותה הצעה, והיא צריכה להיקרא אותו דבר בכולם.
 */

export const IDEA_KIND: Record<IdeaKind, string> = {
  cancel: 'לבטל',
  price: 'התייקר',
  budget: 'מעל התקציב',
  habit: 'הרגל',
  small: 'קניות קטנות',
}

export const chargeCount = (n: number) => (n === 1 ? tr('חיוב אחד') : trf('{n} חיובים', { n }))

/** ‏"ספטמבר 2026 – נובמבר 2026". מקבל את החודשים מהחדש לישן */
export function monthsSpan(months: string[]): string {
  if (!months.length) return ''
  const [last, first] = [months[0], months[months.length - 1]]
  return first === last ? monthLabel(first) : `${monthLabel(first)} – ${monthLabel(last)}`
}

/** מה לעשות */
export function ideaTitle({ kind, name: plain, facts }: SavingIdea): string {
  const name = isolate(plain)
  switch (kind) {
    case 'cancel':
      return trf('לבטל או להקפיא את {name}', { name })
    case 'price':
      return trf('{name}: לבקש את המחיר הקודם', { name })
    case 'budget':
      if (!facts.capped) return trf('{name}: לחזור לתקציב של {limit}', { name, limit: ils(facts.limit ?? 0) })
      return facts.fixed
        ? trf('{name}: לצמצם ברבע את מה שלא קבוע', { name })
        : trf('{name}: לצמצם ברבע', { name })
    case 'habit':
      return facts.cut
        ? trf('{name}: {n} פחות בחודש', { name, n: plural(facts.cut, 'קנייה', 'קניות') })
        : trf('{name}: לצמצם ברבע', { name })
    case 'small':
      return tr('לוותר על חצי מהקניות הקטנות')
  }
}

/** מה ראינו, במשפט או שניים */
export function ideaReason({ kind, facts, evidence, monthlyCost }: SavingIdea): string {
  const { rise, frequency = 'monthly' } = facts
  const rose = rise
    ? trf('התייקר מ-{from} ל-{to} ב-{date}.', { from: ils(rise.from), to: ils(rise.to), date: shortDate(rise.date) })
    : ''
  const often = { freq: frequencyInText(frequency), times: chargeCount(evidence.length) }
  switch (kind) {
    case 'cancel': {
      const why =
        facts.basis === 'user'
          ? trf('סימנתם שזה חיוב קבוע: {freq}.', often)
          : facts.basis === 'standing_order'
            ? trf('הוראת קבע לפי חברת האשראי, {times} עד היום.', often)
            : facts.mixed
              ? trf('כמה חיובים, כל אחד במרווח אחר, {times} עד היום.', often)
              : rise
                ? trf('מגיע {freq}, {times} ברצף.', often)
                : facts.steady
                  ? trf('אותו סכום {freq}, {times} ברצף.', often)
                  : trf('מגיע {freq} בסכום משתנה, {times} ברצף.', often)
      return [why, rose].filter(Boolean).join(' ')
    }
    case 'price':
      return `${rose} ${tr('שווה לבקש את המחיר הקודם, או להשוות לחברה אחרת.')}`
    case 'budget': {
      const { limit = 0, over = 1, months = 1 } = facts
      if (facts.capped) {
        const sums = { limit: ils(limit), cost: ils(monthlyCost) }
        return facts.fixed
          ? trf('קבעתם {limit}, ובדרך כלל יוצאים {cost} בחודש, חלק מהם בחיובים קבועים ובתשלומים. רבע פחות מהשאר הוא צעד ראשון, ואפשר גם לעדכן את התקציב.', sums)
          : trf('קבעתם {limit}, ובדרך כלל יוצאים {cost} בחודש. רבע פחות הוא צעד ראשון, ואפשר גם לעדכן את התקציב.', sums)
      }
      const usual = trf('בדרך כלל יוצאים {cost} בחודש, {over} מעל מה שקבעתם.', {
        cost: ils(monthlyCost),
        over: ils(monthlyCost - limit),
      })
      return months > 1 ? `${usual} ${trf('כך היה ב-{n} מתוך {m} חודשים.', { n: over, m: months })}` : usual
    }
    case 'habit':
      return facts.cut
        ? trf('בערך {n} קניות בחודש, כ-{ticket} כל אחת.', {
            n: Math.round(facts.visits ?? 0),
            ticket: ils(facts.ticket ?? 0),
          })
        : trf('{avg} בחודש בממוצע, ב-{n} מאז תחילת התקופה.', {
            avg: ils(monthlyCost),
            n: plural(evidence.length, 'קנייה', 'קניות'),
          })
    case 'small':
      return trf('בערך {n} קניות של עד 60 ₪ בחודש, ויחד {avg}.', {
        n: Math.round(facts.visits ?? 0),
        avg: ils(monthlyCost),
      })
  }
}

/** איך הגענו למספר. מופיע בחלון הפירוט */
export function ideaMethod(idea: SavingIdea, months: string[]): string {
  if (idea.merchantKey) {
    return tr('העלות בחודש היא לפי החיוב האחרון. חיוב שמגיע כל חודשיים נספר כחצי בכל חודש.')
  }
  if (idea.kind === 'budget') {
    return tr('הסכום הוא של החודש האמצעי בתקופה: חצי מהחודשים היו יקרים ממנו וחצי זולים ממנו. נספר כל מה שיצא בקטגוריה, חוץ מאירועים חד-פעמיים, וחשבון שמגיע פעם בכמה חודשים נספר לפי חלקו בחודש.')
  }
  return trf('ממוצע של {months}. תשלומים, חיובים קבועים ואירועים חד-פעמיים לא נספרו כאן.', {
    months: monthsSpan(months),
  })
}

/** על כמה קניות או חיובים ההצעה נשענת */
export const ideaBasis = ({ merchantKey, evidence }: SavingIdea) =>
  merchantKey ? chargeCount(evidence.length) : plural(evidence.length, 'קנייה', 'קניות')
