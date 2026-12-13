import { useState, type ReactNode } from 'react'
import type { CategoryId } from '../types'
import { txCount } from '../lib/format'
import { tr, trf } from '../lib/i18n'
import { bankNames, similarStores, type Payee } from '../lib/payee'

/** בתי העסק והשמות שלהם, ומה שאפשר לקבוע עליהם. השינוי עצמו חי ב-App */
export interface StoreTools {
  /** ממפתח של כל שם מהבנק אל בית העסק שהוא שייך אליו */
  payees: Map<string, Payee>
  readOnly: boolean
  /** השמות האלה הם בית עסק אחר */
  onSplit: (merchantKey: string, names: string[]) => void
  /** בית העסק השני הוא בעצם הראשון */
  onJoin: (into: string, merchantKey: string) => void
  /** התשובה ל"אותו בית עסק?". ‏undefined = לבטל אותה */
  onAnswer: (a: Payee, b: Payee, same: boolean | undefined) => void
}

/**
 * השמות שבית העסק מגיע בהם מהבנק, כשיש יותר מאחד.
 *
 * הרשימה נקבעת כשהחלון נפתח: שם שהופרד נשאר בה, והכפתור שלו מסומן, כדי שאפשר יהיה
 * להחזיר אותו.
 *
 * ‏children היא הכותרת של מה שבא אחריה, והיא נחוצה רק כשיש רשימת שמות להפריד ממנה.
 */
export function StoreNames({ payee, stores, children }: { payee: Payee; stores: StoreTools; children?: ReactNode }) {
  const [names] = useState(() => bankNames(payee))
  const [home, ...others] = names
  if (!others.length) return null
  const own = stores.payees.get(home.keys[0])
  return (
    <>
      <h3 className="evidence-head">{tr('השמות בבנק')}</h3>
      <ul className="evidence">
        {names.map((n) => {
          const apart = stores.payees.get(n.keys[0]) !== own
          return (
            <li key={n.name}>
              <span className="evidence-name">
                <bdi>{n.name}</bdi>
              </span>
              <span className="dim">{txCount(n.count)}</span>
              {n !== home && !stores.readOnly && (
                <button
                  className={`chip ${apart ? 'active' : ''}`}
                  aria-pressed={apart}
                  aria-label={trf('{name} הוא בית עסק אחר', { name: n.name })}
                  onClick={() => (apart ? stores.onJoin(home.keys[0], n.keys[0]) : stores.onSplit(home.keys[0], n.keys))}
                >
                  {tr('בית עסק אחר')}
                </button>
              )}
            </li>
          )
        })}
      </ul>
      {children && <h3 className="evidence-head">{children}</h3>}
    </>
  )
}

const SHOWN = 5

/**
 * שני שמות דומים שמחייבים באופן קבוע, ולא ברור אם זה אותו גוף.
 *
 * הזוגות נקבעים כשהמסך נפתח. התשובה מאחדת או מפרידה מיד, והשורה נשארת כדי שאפשר יהיה
 * להתחרט.
 */
export function SimilarStores({
  candidates,
  stores,
}: {
  candidates: Array<{ merchantKey: string; category: CategoryId }>
  stores: StoreTools
}) {
  const { payees, readOnly } = stores
  const [pairs] = useState(() =>
    similarStores(candidates, payees)
      .slice(0, SHOWN)
      .map((pair) => pair.map((item) => payees.get(item.merchantKey)!)),
  )
  if (!pairs.length || readOnly) return null
  return (
    <details className="card fold">
      <summary>{trf('אולי אותו בית עסק ({n})', { n: pairs.length })}</summary>
      <div className="card-sub">{tr('שמות דומים באותה קטגוריה. אם זה אותו גוף, החיובים של שניהם ייספרו יחד.')}</div>
      <ul className="fold-list">
        {pairs.map(([a, b]) => {
          const now = payees.get(b.key)
          const same = now === payees.get(a.key)
          const apart = !same && !!now?.store
          const answer = (value: boolean, chosen: boolean, label: string) => (
            <button
              className={`chip ${chosen ? 'active' : ''}`}
              aria-pressed={chosen}
              aria-label={`${label}: ${a.name}, ${b.name}`}
              onClick={() => stores.onAnswer(a, b, chosen ? undefined : value)}
            >
              {label}
            </button>
          )
          return (
            <li key={`${a.key}|${b.key}`}>
              <span className="grow similar-names">
                <bdi>{a.name}</bdi>
                <bdi>{b.name}</bdi>
              </span>
              <span className="maybe-answer">
                {answer(true, same, tr('אותו בית עסק'))}
                {answer(false, apart, tr('שניים שונים'))}
              </span>
            </li>
          )
        })}
      </ul>
    </details>
  )
}
