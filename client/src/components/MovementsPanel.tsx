import { useMemo, useState, type ReactNode } from 'react'
import type { AccountMovement, MovementKind, Transaction } from '../types'
import { countsAsExpense, countsAsIncome } from '../types'
import { cycleMonth } from '../lib/cycle'
import { ils, ilsExact, monthLabel, plural, shortDate } from '../lib/format'
import { tr, trf } from '../lib/i18n'
import { enteredByHand, type IncomeBook } from '../lib/income'
import OneTime from './OneTime'

interface Props {
  /** המעבר בין הכרטיסים לחשבון, שמשותף לשני המסכים */
  switcher: ReactNode
  movements: AccountMovement[]
  /** העסקאות אחרי כללי בית העסק — כדי לזהות תשלום שנרשם גם ידנית */
  transactions: Transaction[]
  month: string
  query: string
  onQueryChange: (q: string) => void
  income: IncomeBook
  /** בני הבית שאפשר לשייך אליהם תנועה */
  people: string[]
  onSetOneOff: (id: string, oneOff: boolean) => void
  onSetPerson: (id: string, person: string) => void
  onImport: () => void
  onShowIncome: () => void
}

const KIND_LABEL: Record<MovementKind, string> = {
  card_settlement: 'חיוב כרטיס',
  salary: 'משכורת',
  transfer: 'העברה פנימית',
  investment: 'השקעה',
  fee: 'עמלה',
  cash: 'מזומן',
  cheque: 'שיק',
  income: 'הכנסה',
  expense: 'הוצאה',
}

/** למה תנועה לא נספרת. בלי הסבר, "חיוב כרטיס 8,285" שחסר בסיכום נראה כמו טעות */
const WHY_NEUTRAL: Partial<Record<MovementKind, string>> = {
  card_settlement: 'לא נספר: הקניות עצמן מגיעות מקובץ הכרטיס',
  transfer: 'לא נספר: הכסף עבר בין חשבונות שלכם',
  investment: 'לא נספר: זה חיסכון, לא הוצאה',
}

/** חשבון הבנק: מה נכנס, מה יצא ממנו ישירות, ומה מופיע בו ולא נספר */
export default function MovementsPanel(props: Props) {
  const { switcher, movements, transactions, month, query, onQueryChange, income, people } = props
  const [allMonths, setAllMonths] = useState(false)
  const [countedOnly, setCountedOnly] = useState(false)

  /*
   * ההכנסות נספרות כאן בדיוק כמו במסך ההכנסות: משכורת שנכנסה ב-31 שייכת לחודש
   * הבא, וזיכוי שסומן "לא הכנסה" לא נספר. בלי זה שני מסכים מציגים שני סכומים.
   */
  const { incomeMonth, notIncome } = useMemo(() => {
    const incomeMonth = new Map<string, string>()
    const notIncome = new Set<string>()
    for (const source of income.sources) {
      for (const [m, rows] of source.rows) for (const row of rows) incomeMonth.set(row.id, m)
      if (source.excluded) for (const row of source.movements) notIncome.add(row.id)
    }
    return { incomeMonth, notIncome }
  }, [income])
  const twins = useMemo(() => enteredByHand(movements, transactions), [movements, transactions])

  const monthOf = (m: AccountMovement) => incomeMonth.get(m.id) ?? cycleMonth(m.date)
  const isCounted = (m: AccountMovement) =>
    (countsAsIncome(m) && !notIncome.has(m.id)) || (countsAsExpense(m) && !twins.has(m.id))
  const whyNot = (m: AccountMovement): string =>
    m.pending
      ? tr('עוד לא בוצע')
      : WHY_NEUTRAL[m.kind]
        ? tr(WHY_NEUTRAL[m.kind]!)
        : notIncome.has(m.id)
          ? tr('לא נספר: זו לא הכנסה')
          : twins.has(m.id)
            ? tr('לא נספר שוב: כבר רשום אצלכם כתשלום ידני')
            : ''

  const scope = allMonths ? movements : movements.filter((m) => monthOf(m) === month)
  const sum = (list: AccountMovement[]) => list.reduce((s, m) => s + Math.abs(m.amount), 0)
  const counted = scope.filter(isCounted)
  const incoming = counted.filter((m) => m.amount > 0)
  const outgoing = counted.filter((m) => m.amount < 0)
  const skipped = scope.filter((m) => !m.pending && !isCounted(m))
  const oneOff = sum(outgoing.filter((m) => m.oneOff))

  const q = query.trim().toLowerCase()
  const rows = scope
    .filter((m) => !countedOnly || isCounted(m))
    .filter((m) => !q || `${m.description} ${m.person ?? ''} ${m.reference}`.toLowerCase().includes(q))
    .sort((a, b) => b.date.localeCompare(a.date))

  return (
    <div className="grid">
      <div className="page-head">
        <div>
          <h1 className="page-title">{tr('עסקאות')}</h1>
          <div className="page-sub">
            {plural(rows.length, 'תנועה', 'תנועות')} · {allMonths ? tr('כל החודשים') : monthLabel(month)}
          </div>
        </div>
      </div>

      {switcher}

      {!movements.length ? (
        <div className="card empty-state">
          <div className="card-title">{tr('עוד לא יובא קובץ עו״ש')}</div>
          <p className="dim">
            {tr('כשמייבאים את קובץ העו״ש מהבנק, ההכנסות מתעדכנות לבד, והוצאות שלא עוברות בכרטיס, כמו שכירות והלוואה, נספרות גם הן.')}
          </p>
          <button className="btn" onClick={props.onImport}>
            {tr('ייבוא קובץ עו״ש')}
          </button>
        </div>
      ) : (
        <>
          <div className="kpis three">
            <div className="card">
              <div className="stat-label">{tr('נכנס לחשבון')}</div>
              <div className="stat-value">{ils(sum(incoming))}</div>
              <div className="stat-note">
                <button className="link-btn" onClick={props.onShowIncome}>
                  {tr('הפירוט ב״הכנסות ויעדים״')}
                </button>
              </div>
            </div>
            <div className="card">
              <div className="stat-label">{tr('יצא ישירות מהחשבון')}</div>
              <div className="stat-value">{ils(sum(outgoing))}</div>
              <div className="stat-note">
                {oneOff ? trf('מתוכם {sum} חד-פעמי', { sum: ils(oneOff) }) : tr('מה שלא עובר בכרטיס')}
              </div>
            </div>
            <div className="card">
              <div className="stat-label">{tr('מופיע בקובץ ולא נספר')}</div>
              <div className="stat-value">{ils(sum(skipped))}</div>
              <div className="stat-note">{tr('הסיבה כתובה ליד כל תנועה')}</div>
            </div>
          </div>

          <div className="filter-row">
            {query && (
              <button className="chip active" onClick={() => onQueryChange('')} title={tr('ניקוי החיפוש')}>
                🔎 {query} ✕
              </button>
            )}
            <button
              className={`filter-toggle ${allMonths ? 'on' : ''}`}
              aria-pressed={allMonths}
              onClick={() => setAllMonths((v) => !v)}
            >
              {tr('כל החודשים')}
            </button>
            <button
              className={`filter-toggle ${countedOnly ? 'on' : ''}`}
              aria-pressed={countedOnly}
              onClick={() => setCountedOnly((v) => !v)}
            >
              {tr('רק מה שנספר')}
            </button>
          </div>

          <div className="card flush">
            <datalist id="movement-people">
              {people.map((p) => (
                <option key={p} value={p} />
              ))}
            </datalist>
            <div className="table-wrap">
              <table className="tx-table packed movements responsive">
                <thead>
                  <tr>
                    <th>{tr('תאריך')}</th>
                    <th>{tr('תיאור')}</th>
                    <th>{tr('סוג')}</th>
                    <th className="num">{tr('סכום')}</th>
                    <th>{tr('של מי')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((m) => {
                    const why = whyNot(m)
                    const assigned = monthOf(m)
                    return (
                      <tr key={m.id} className={why ? 'muted-row' : ''}>
                        <td className="num dim tx-date" data-label={tr('תאריך')}>
                          {shortDate(m.date)}
                        </td>
                        <td className="cell-merchant">
                          <span className="strong">{m.description}</span>
                          {why && <div className="mini-label">{why}</div>}
                          {!why && assigned !== cycleMonth(m.date) && (
                            <div className="mini-label">{trf('נספר ב{month}', { month: monthLabel(assigned) })}</div>
                          )}
                        </td>
                        <td className="move-kind" data-label={tr('סוג')}>{tr(KIND_LABEL[m.kind] ?? m.kind)}</td>
                        <td className={`num strong tx-amount ${!why && m.amount > 0 ? 'amount-in' : ''}`} data-label={tr('סכום')}>
                          <span dir="ltr">
                            {m.amount > 0 ? '+' : '−'}
                            {ilsExact(Math.abs(m.amount))}
                          </span>
                        </td>
                        <td className="move-person" data-label={tr('של מי')}>
                          {/* טקסט חופשי עם השלמה, כמו שדה "של מי" בהכנסות — רשימה
                              סגורה הייתה ריקה עד שמוגדר בן בית ראשון */}
                          <input
                            className="person-input"
                            type="text"
                            list="movement-people"
                            value={m.person ?? ''}
                            placeholder="—"
                            onChange={(e) => props.onSetPerson(m.id, e.target.value)}
                            aria-label={trf('של מי: {name}', { name: m.description })}
                          />
                        </td>
                        <td className="cell-action">
                          {!why && (
                            <OneTime
                              checked={!!m.oneOff}
                              name={m.description}
                              onChange={(v) => props.onSetOneOff(m.id, v)}
                            />
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            {!rows.length && (
              <p className="dim table-hint">
                {q || countedOnly
                  ? tr('אין תנועות להצגה בסינון הנוכחי.')
                  : trf('אין בקובץ תנועות מ{month}.', { month: monthLabel(month) })}
              </p>
            )}
          </div>
        </>
      )}
    </div>
  )
}
