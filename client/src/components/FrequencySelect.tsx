import type { Frequency } from '../types'
import { FREQUENCIES, FREQUENCY_SHORT } from '../lib/frequency'
import { tr, trf } from '../lib/i18n'

/**
 * כל כמה זמן בית העסק מחייב.
 *
 * כל עוד לא בחרתם מוצג מה שזוהה לבד. פעם כל בית עסק הוצג כ"חודשי" עד שתיקנו אותו,
 * ולכן ארוחה בודדת נראתה כמו מנוי.
 */
export default function FrequencySelect({
  name,
  chosen,
  detected,
  mixed,
  maybe,
  disabled,
  className,
  onChange,
}: {
  /** שם בית העסק, לקוראי מסך */
  name: string
  chosen?: Frequency
  detected?: Frequency
  /** כמה חיובים, כל אחד במרווח אחר. אין מילה אחת שמתארת אותם */
  mixed?: boolean
  /** אולי קבוע, ומחכה לתשובה */
  maybe?: Frequency
  disabled?: boolean
  className?: string
  /** ‏undefined = חזרה לזיהוי האוטומטי */
  onChange: (frequency: Frequency | undefined) => void
}) {
  return (
    <select
      className={className}
      value={chosen ?? ''}
      disabled={disabled}
      aria-label={trf('כל כמה זמן {name} מחייב', { name })}
      onChange={(e) => onChange((e.target.value || undefined) as Frequency | undefined)}
    >
      <option value="">
        {chosen
          ? tr('זיהוי אוטומטי')
          : mixed
            ? tr('כמה מרווחים')
            : detected
              ? trf('{freq} (זוהה לבד)', { freq: tr(FREQUENCY_SHORT[detected]) })
              : maybe
                ? trf('אולי {freq}', { freq: tr(FREQUENCY_SHORT[maybe]).toLowerCase() })
                : tr('לא זוהה')}
      </option>
      {FREQUENCIES.map((f) => (
        <option key={f} value={f}>
          {tr(FREQUENCY_SHORT[f])}
        </option>
      ))}
    </select>
  )
}
