import { useState } from 'react'
import type { Transaction } from '../types'
import { ilsExact, shortDate } from '../lib/format'
import { tr, trf } from '../lib/i18n'
import OneTime from './OneTime'

const ROWS = 8

/**
 * הקניות שמספר נשען עליהן.
 *
 * ‏asBilled מציג את השם שהגיע מהבנק ולא את השם של בית העסק: כשכל השורות הן של אותו
 * אחד, השם שלו כבר בכותרת, ומה שמעניין הוא באיזה שם הגיע כל חיוב.
 *
 * ‏onToggle מוסיף לכל קנייה סימון "חד-פעמי". הרשימה עצמה לא זזה כשמסמנים: שורה
 * שנעלמת מתחת לאצבע לא משאירה דרך לבטל, ולא ברור מה קרה לה.
 */
export default function Evidence({
  rows,
  asBilled,
  oneOff,
  onToggle,
}: {
  rows: Transaction[]
  asBilled?: boolean
  oneOff?: Set<string>
  onToggle?: (id: string, oneOff: boolean) => void
}) {
  const [all, setAll] = useState(false)
  const shown = all ? rows : rows.slice(0, ROWS)
  return (
    <div>
      <ul className="evidence">
        {shown.map((t) => {
          const marked = oneOff?.has(t.id) ?? false
          return (
            <li key={t.id} className={marked ? 'marked' : ''}>
              <span className="dim num">{shortDate(t.date)}</span>
              <span className="evidence-name">{(asBilled && t.bankName) || t.merchant}</span>
              <span className="num">{ilsExact(t.amount)}</span>
              {onToggle && <OneTime checked={marked} name={t.merchant} onChange={(v) => onToggle(t.id, v)} />}
            </li>
          )
        })}
      </ul>
      {rows.length > ROWS && (
        <button className="link-btn" onClick={() => setAll((v) => !v)}>
          {all ? tr('הצגת פחות') : trf('ועוד {n}', { n: rows.length - ROWS })}
        </button>
      )}
    </div>
  )
}
