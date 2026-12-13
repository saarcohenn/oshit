import type { Frequency } from '../types'
import { frequencyInText } from '../lib/frequency'
import { tr, trf } from '../lib/i18n'
import type { MaybeRecurring } from '../lib/recurring'

/**
 * "זה קבוע?" בלחיצה אחת. התשובה נשארת מסומנת, ולחיצה נוספת מבטלת אותה: כפתור
 * שנעלם אחרי הלחיצה לא משאיר דרך לתקן טעות.
 */
export default function MaybeAnswer({
  maybe,
  chosen,
  onAnswer,
}: {
  maybe: MaybeRecurring
  chosen?: Frequency
  /** ‏undefined = לבטל את התשובה */
  onAnswer: (frequency: Frequency | undefined) => void
}) {
  const answer = (frequency: Frequency, label: string) => (
    <button
      className={`chip ${chosen === frequency ? 'active' : ''}`}
      aria-pressed={chosen === frequency}
      aria-label={`${label}: ${maybe.merchant}`}
      onClick={() => onAnswer(chosen === frequency ? undefined : frequency)}
    >
      {label}
    </button>
  )
  return (
    <span className="maybe-answer">
      {answer(maybe.frequency, trf('כן, {freq}', { freq: frequencyInText(maybe.frequency) }))}
      {answer('oneoff', tr('לא קבוע'))}
    </span>
  )
}
