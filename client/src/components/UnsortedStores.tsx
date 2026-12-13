import { useState } from 'react'
import type { MerchantRule, Transaction } from '../types'
import { useCategories } from '../lib/categoryContext'
import { dotted, ils, pct, txCount } from '../lib/format'
import { tr, trf } from '../lib/i18n'
import type { SavingsReport, UnsortedStore } from '../lib/savings'
import { monthsSpan } from '../lib/savingsText'
import Evidence from './Evidence'
import Modal from './Modal'
import type { StoreTools } from './StoreNames'

/** מתחת לאחוז הזה הכסף שבלי קטגוריה לא משנה את התמונה, והכרטיס רק מפריע */
const MIN_SHARE = 10
const ROWS = 6

interface Props {
  report: SavingsReport
  transactions: Transaction[]
  stores: StoreTools
  onSetMerchantRule: (merchantKey: string, patch: Partial<Omit<MerchantRule, 'merchantKey'>>) => void
  onSetOneOff: (transactionId: string, oneOff: boolean) => void
  onShowAll: () => void
}

/**
 * הכסף שאין לו קטגוריה, ולכן גם אין מה להציע עליו.
 *
 * הוא יכול להיות רוב ההוצאה, ומתרכז בדרך כלל בכמה בתי עסק. לכן הגדולים מופיעים כאן
 * עם הבחירה לידם, במקום להפנות לרשימה של מאות שורות במסך אחר.
 */
export default function UnsortedStores({ report, transactions, stores, onSetMerchantRule, onSetOneOff, onShowAll }: Props) {
  const cats = useCategories()
  /** מה שכבר היה על המסך כשענו על אחת השורות. מי שסווג נשאר במקומו, והבא בתור מצטרף בסוף */
  const [kept, setKept] = useState<UnsortedStore[]>([])
  const [opened, setOpened] = useState<UnsortedStore | null>(null)

  const chosen = (store: UnsortedStore) => stores.payees.get(store.merchantKey)?.rule.category
  const waiting = report.unsorted.filter((s) => !chosen(s))
  const money = (list: UnsortedStore[]) => list.reduce((sum, s) => sum + s.monthly, 0)
  const share = pct(money(waiting), report.monthlyAverage)
  if (!kept.length && share < MIN_SHARE) return null

  const inLine = new Map(waiting.map((s) => [s.merchantKey, s]))
  const isKept = new Set(kept.map((s) => s.merchantKey))
  const room = ROWS - kept.filter((s) => inLine.has(s.merchantKey)).length
  const rows = [
    // סימון של קנייה כחד-פעמית משנה את הסכום של השורה, ולא רק את הרשימה
    ...kept.map((s) => inLine.get(s.merchantKey) ?? s),
    ...waiting.filter((s) => !isKept.has(s.merchantKey)).slice(0, Math.max(0, room)),
  ]
  const left = rows.filter((s) => inLine.has(s.merchantKey))
  const covers = { n: left.length, p: pct(money(left), money(waiting)) }

  return (
    <section className="card">
      <div className="card-head">
        <div>
          <div className="card-title">{tr('כסף בלי קטגוריה')}</div>
          <div className="card-sub">
            {waiting.length === 0
              ? tr('לכל מה שיצא בחודשים האלה יש עכשיו קטגוריה.')
              : `${trf('{p}% ממה שיוצא בחודש רגיל עוד בלי קטגוריה, ולכן אין לנו מה להציע עליו.', { p: share })} ${
                  left.length === 1
                    ? trf('בחרו קטגוריה לבית העסק שכאן, ותכסו {p}% מהסכום.', covers)
                    : trf('בחרו קטגוריה ל-{n} בתי העסק שכאן, ותכסו {p}% מהסכום.', covers)
                }`}
          </div>
        </div>
        {waiting.length > left.length && (
          <button className="btn ghost sm" onClick={onShowAll}>
            {tr('כל בתי העסק בלי קטגוריה')}
          </button>
        )}
      </div>

      <ul className="fold-list unsorted-list">
        {rows.map((store) => (
          <li key={store.merchantKey}>
            <span className="grow">
              <bdi>{store.name}</bdi>
              <small className="dim">
                {trf('{sum} בחודש', { sum: ils(store.monthly) })},{' '}
                <button className="link-btn" onClick={() => setOpened(store)}>
                  {txCount(store.purchases.length)}
                </button>
              </small>
            </span>
            <select
              className="filter"
              value={chosen(store) ?? ''}
              disabled={stores.readOnly}
              aria-label={trf('הקטגוריה של {name}', { name: store.name })}
              onChange={(e) => {
                setKept(rows)
                onSetMerchantRule(store.merchantKey, { category: e.target.value })
              }}
            >
              <option value="" disabled>
                {tr('בחירת קטגוריה')}
              </option>
              {cats.list.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.emoji} {c.name}
                </option>
              ))}
            </select>
          </li>
        ))}
      </ul>

      {opened && (
        <Modal
          wide
          title={opened.name}
          subtitle={dotted(trf('{sum} בחודש', { sum: ils(opened.monthly) }), monthsSpan(report.months))}
          onClose={() => setOpened(null)}
        >
          <Evidence
            rows={opened.purchases}
            asBilled
            oneOff={new Set(transactions.filter((t) => t.oneOff).map((t) => t.id))}
            onToggle={
              stores.readOnly
                ? undefined
                : (id, oneOff) => {
                    setKept(rows)
                    onSetOneOff(id, oneOff)
                  }
            }
          />
        </Modal>
      )}
    </section>
  )
}
