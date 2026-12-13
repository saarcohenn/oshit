import { useMemo, useState, type ReactNode } from 'react'
import type {
  CategoryId,
  Frequency,
  Goal,
  MerchantRule,
  Necessity,
  Transaction,
  TxAnnotation,
} from '../types'
import { NECESSITY_LABEL } from '../lib/categories'
import { useCategories } from '../lib/categoryContext'
import { transactionMonth } from '../lib/analytics'
import { noteMatches } from '../lib/contextNotes'
import { FREQUENCY_LABEL, frequencyInText, monthlyEquivalent } from '../lib/frequency'
import { addMonths } from '../lib/plan'
import type { Recurring } from '../lib/recurring'
import { ils, ilsExact, monthLabel, shortDate, txCount } from '../lib/format'
import type { NoteTools } from './ContextNotes'
import FrequencySelect from './FrequencySelect'
import ManualPaymentForm, { type ManualPaymentDraft } from './ManualPaymentForm'
import { tr, trf } from '../lib/i18n'

interface Props {
  /** המעבר בין הכרטיסים לחשבון, שמשותף לשני המסכים */
  switcher: ReactNode
  transactions: Transaction[]
  month: string
  annotations: Record<string, TxAnnotation>
  goals: Goal[]
  /** התדירות שנבחרה ביד לכל בית עסק */
  frequencies: Record<string, Frequency>
  /** מה שזוהה לבד. בית עסק שאינו כאן הוא לא חיוב קבוע */
  detected: Record<string, Recurring>
  notes: NoteTools
  /** סינון לפי יעד — מגיע ממסך "הכנסות ויעדים" בלחיצה על "הצגת ההוצאות" */
  goalFilter: string | null
  /** החיפוש חי בכותרת האפליקציה, כדי שאפשר יהיה לחפש מכל מסך */
  query: string
  onQueryChange: (q: string) => void
  onClearGoalFilter: () => void
  onSetMerchantRule: (merchantKey: string, patch: Partial<Omit<MerchantRule, 'merchantKey'>>) => void
  onSetAnnotation: (transactionId: string, patch: Partial<TxAnnotation>) => void
  onSetOneOff: (transactionId: string, oneOff: boolean) => void
  onSaveManual: (draft: ManualPaymentDraft, frequency: Frequency | undefined) => void
  onDeleteManual: (id: string) => void
}

type SortKey = 'date' | 'amount' | 'merchant'

export default function TransactionsTable({
  switcher,
  transactions,
  month,
  annotations,
  goals,
  frequencies,
  detected,
  notes,
  goalFilter,
  query,
  onQueryChange,
  onClearGoalFilter,
  onSetMerchantRule,
  onSetAnnotation,
  onSetOneOff,
  onSaveManual,
  onDeleteManual,
}: Props) {
  const cats = useCategories()
  const [categoryFilter, setCategoryFilter] = useState<CategoryId | 'all'>('all')
  const [necessityFilter, setNecessityFilter] = useState<Necessity | 'all'>('all')
  const [allMonths, setAllMonths] = useState(false)
  const [sort, setSort] = useState<SortKey>('amount')
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [formOpen, setFormOpen] = useState(false)
  const [editingManual, setEditingManual] = useState<Transaction | null>(null)

  const activeGoal = goals.find((g) => g.id === goalFilter) ?? null
  // סינון לפי יעד מתעלם מהחודש הנבחר: הוצאות ליעד אחד מתפרסות על פני חודשים
  const showAllMonths = allMonths || !!activeGoal

  function toggle(id: string) {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase()
    const filtered = transactions.filter((t) => {
      if (activeGoal) {
        const assigned = annotations[t.id]?.goalId
        const belongs = assigned
          ? assigned === activeGoal.id
          : !!activeGoal.linkedCategory && t.category === activeGoal.linkedCategory
        if (!belongs) return false
      } else if (!showAllMonths && transactionMonth(t) !== month) {
        return false
      }
      if (categoryFilter !== 'all' && t.category !== categoryFilter) return false
      if (necessityFilter !== 'all' && t.necessity !== necessityFilter) return false

      const ann = annotations[t.id]
      if (
        q &&
        !t.merchant.toLowerCase().includes(q) &&
        !(t.bankName ?? '').toLowerCase().includes(q) &&
        !t.card.toLowerCase().includes(q) &&
        !(ann?.reference ?? '').toLowerCase().includes(q) &&
        !(ann?.note ?? '').toLowerCase().includes(q)
      )
        return false
      return true
    })

    return filtered.sort((a, b) => {
      if (sort === 'amount') return b.amount - a.amount
      if (sort === 'merchant') return a.merchant.localeCompare(b.merchant, 'he')
      return b.chargeDate.localeCompare(a.chargeDate) || b.date.localeCompare(a.date)
    })
  }, [
    transactions,
    month,
    showAllMonths,
    categoryFilter,
    necessityFilter,
    query,
    sort,
    annotations,
    activeGoal,
  ])

  const total = rows.reduce((s, t) => s + t.amount, 0)
  const manualCount = rows.filter((t) => t.manual).length

  /** החודש המוקדם ביותר שיש עליו נתונים — לזיהוי תשלומים קודמים שלא יובאו */
  const earliestMonth = useMemo(
    () => transactions.map(transactionMonth).sort()[0] ?? null,
    [transactions],
  )

  const freqOf = (t: Transaction): Frequency =>
    frequencies[t.merchantKey] ?? detected[t.merchantKey]?.frequency ?? 'oneoff'
  const spread = (t: Transaction) => !['monthly', 'oneoff'].includes(freqOf(t))
  const nonMonthly = rows.filter(spread)
  const normalizedTotal = rows.reduce(
    (sum, t) => sum + (spread(t) ? monthlyEquivalent(t.amount, freqOf(t)) : t.amount),
    0,
  )

  const events = notes.notes.filter((n) => n.effect === 'one_time')

  return (
    <div className="grid">
      <div className="page-head">
        <div>
          <h1 className="page-title">{tr('עסקאות')}</h1>
          <div className="page-sub">
            {txCount(rows.length)} · {ilsExact(total)}
            {!showAllMonths && <> · {monthLabel(month)}</>}
            {manualCount > 0 && (
              <>
                {' '}
                · {manualCount === 1 ? tr('תשלום ידני אחד') : trf('{n} תשלומים ידניים', { n: manualCount })}
              </>
            )}
          </div>
        </div>
        <button
          className="btn"
          onClick={() => {
            setEditingManual(null)
            setFormOpen(true)
          }}
        >{tr('+ תשלום שלא בכרטיס')}</button>
      </div>

      {formOpen && (
        <ManualPaymentForm
          editing={editingManual ?? undefined}
          editingFrequency={editingManual ? frequencies[editingManual.merchantKey] : undefined}
          defaultDate={`${month}-01`}
          onSave={(draft, frequency) => {
            onSaveManual(draft, frequency)
            setFormOpen(false)
            setEditingManual(null)
          }}
          onCancel={() => {
            setFormOpen(false)
            setEditingManual(null)
          }}
        />
      )}

      {activeGoal && (
        <div className="notice goal-filter">
          <span>
            {trf('ההוצאות של {goal}, מכל החודשים ומכל הקטגוריות: {sum} ב-{n}.', {
              goal: `${activeGoal.emoji} ${activeGoal.name}`,
              sum: ils(total),
              n: txCount(rows.length),
            })}
          </span>
          <button className="btn ghost sm" onClick={onClearGoalFilter}>{tr('ניקוי הסינון')}</button>
        </div>
      )}

      {switcher}

      <div className="filter-row">
        {query && (
          <button className="chip active" onClick={() => onQueryChange('')} title={tr('ניקוי החיפוש')}>
            🔎 {query} ✕
          </button>
        )}
        <select
          className="filter"
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value as CategoryId | 'all')}
        >
          <option value="all">{tr('כל הקטגוריות')}</option>
          {cats.list.map((c) => (
            <option key={c.id} value={c.id}>
              {c.emoji} {c.name}
            </option>
          ))}
        </select>
        <select
          className="filter"
          value={necessityFilter}
          onChange={(e) => setNecessityFilter(e.target.value as Necessity | 'all')}
        >
          <option value="all">{tr('כל רמות הנחיצות')}</option>
          <option value="mandatory">{tr('חובה')}</option>
          <option value="semi">{tr('חצי-חובה')}</option>
          <option value="optional">{tr('מותרות')}</option>
        </select>
        <select className="filter" value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
          <option value="amount">{tr('מיון: סכום')}</option>
          <option value="date">{tr('מיון: תאריך')}</option>
          <option value="merchant">{tr('מיון: שם בית עסק')}</option>
        </select>
        {!activeGoal && (
          <button
            className={`filter-toggle ${allMonths ? 'on' : ''}`}
            aria-pressed={allMonths}
            onClick={() => setAllMonths((v) => !v)}
          >
            {tr('כל החודשים')}
          </button>
        )}
        <button
          className="link-btn strong-link spacer"
          onClick={() =>
            setExpanded(expanded.size === rows.length ? new Set() : new Set(rows.map((t) => t.id)))
          }
        >
          {expanded.size === rows.length && rows.length > 0 ? tr('סגירת הכול') : tr('פתיחת הכול')}
        </button>
      </div>

      {nonMonthly.length > 0 && (
        <div className="notice warn">
          {tr('ברשימה יש')}{' '}
          {nonMonthly.length === 1
            ? tr('חיוב אחד שאינו חודשי')
            : trf('{n} חיובים שאינם חודשיים', { n: nonMonthly.length })}{' '}
          {tr('(חשמל, מים, ארנונה וכדומה). מנורמל לחודש, הסכום המוצג שווה ל-')}
          <strong>{ils(normalizedTotal)}</strong>{' '}
          {trf('בחודש במקום {sum} — זה המספר להשוואה מול תקציב חודשי.', { sum: ils(total) })}
        </div>
      )}

      <div className="card flush">
        <div className="table-wrap">
          <table className="tx-table packed purchases responsive">
            <thead>
              <tr>
                <th style={{ width: 34 }} />
                <th>{tr('תאריך')}</th>
                <th>{tr('בית עסק')}</th>
                <th className="num">{tr('סכום')}</th>
                <th>{tr('קטגוריה')}</th>
                <th>{tr('נחיצות')}</th>
                <th>{tr('תדירות')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => {
                const ann = annotations[t.id]
                const isOpen = expanded.has(t.id)
                const freq = freqOf(t)
                const goal = goals.find((g) => g.id === ann?.goalId)
                const event = events.find((n) => noteMatches(n, t))

                return [
                  <tr
                    key={t.id}
                    className={`tx-row ${isOpen ? 'open' : ''}`}
                    onClick={() => toggle(t.id)}
                  >
                    <td className="cell-chevron">
                      <span className={`chevron ${isOpen ? 'open' : ''}`} aria-hidden>
                        ▾
                      </span>
                    </td>
                    <td className="num dim tx-date" data-label={tr('תאריך')}>
                      {shortDate(t.date)}
                      {showAllMonths && (
                        <div className="mini-label">{trf('חיוב: {month}', { month: monthLabel(transactionMonth(t)) })}</div>
                      )}
                    </td>
                    <td className="cell-merchant">
                      <span className="strong">{t.merchant}</span>
                      {t.manual && <span className="chip active tag">{tr('ידני')}</span>}
                      {t.installment && (
                        <span className="chip tag">
                          {trf('תשלום {cur}/{total}', {
                          cur: t.installment.current,
                          total: t.installment.total,
                        })}
                        </span>
                      )}
                      {(event || t.oneOff) && (
                        <span className="note-tag event tag" title={event?.text}>
                          {event ? tr('אירוע') : tr('חד-פעמי')}
                        </span>
                      )}
                      {goal && (
                        <span className="chip active tag">
                          {goal.emoji} {goal.name}
                        </span>
                      )}
                      {ann?.reference && <div className="tx-ref">📌 {ann.reference}</div>}
                      {ann?.note && !isOpen && <div className="tx-note-hint">💬 {ann.note}</div>}
                      {t.paidVia && (
                        <div className="alias-orig">
                          {trf('שולם דרך {who}', { who: t.paidVia })}
                        </div>
                      )}
                    </td>
                    <td className="num strong tx-amount" data-label={tr('סכום')}>
                      <span>
                        {ilsExact(t.amount)}
                        {spread(t) && (
                          <div className="mini-label">
                            ≈ {trf('{sum} בחודש', { sum: ils(monthlyEquivalent(t.amount, freq)) })}
                          </div>
                        )}
                      </span>
                    </td>
                    <td className="tx-category" data-label={tr('קטגוריה')} onClick={(e) => e.stopPropagation()}>
                      <select
                        className="cat-select"
                        value={t.category}
                        onChange={(e) =>
                          onSetMerchantRule(t.merchantKey, { category: e.target.value as CategoryId })
                        }
                      >
                        {cats.list.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.emoji} {c.name}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="tx-need" data-label={tr('נחיצות')} onClick={(e) => e.stopPropagation()}>
                      <select
                        className={`need-select ${t.necessity}`}
                        value={t.necessity}
                        onChange={(e) =>
                          onSetMerchantRule(t.merchantKey, { necessity: e.target.value as Necessity })
                        }
                      >
                        {(['mandatory', 'semi', 'optional'] as Necessity[]).map((n) => (
                          <option key={n} value={n}>
                            {tr(NECESSITY_LABEL[n])}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="tx-often" data-label={tr('תדירות')} onClick={(e) => e.stopPropagation()}>
                      <FrequencySelect
                        className="freq-select"
                        name={t.merchant}
                        chosen={frequencies[t.merchantKey]}
                        detected={detected[t.merchantKey]?.frequency}
                        mixed={detected[t.merchantKey]?.mixed}
                        onChange={(frequency) => onSetMerchantRule(t.merchantKey, { frequency })}
                      />
                    </td>
                  </tr>,

                  isOpen && (
                    <tr key={`${t.id}-details`} className="tx-details-row">
                      <td colSpan={7}>
                        <div className="tx-details">
                          <div className="tx-details-main">
                            <label className="form-field">
                              <span>{tr('📌 אסמכתא — למה היה התשלום הזה')}</span>
                              <input
                                type="text"
                                value={ann?.reference ?? ''}
                                placeholder={tr('למשל: מקדמה לצלם החתונה')}
                                onChange={(e) =>
                                  onSetAnnotation(t.id, { reference: e.target.value || undefined })
                                }
                              />
                            </label>

                            <label className="form-field">
                              <span>{tr('💬 הערה')}</span>
                              <textarea
                                rows={3}
                                value={ann?.note ?? ''}
                                placeholder={tr('כל מה שתרצו לזכור על העסקה הזו')}
                                onChange={(e) =>
                                  onSetAnnotation(t.id, { note: e.target.value || undefined })
                                }
                              />
                            </label>

                            <label className="form-field">
                              <span>{tr('🏔️ שיוך להוצאה גדולה')}</span>
                              <select
                                value={ann?.goalId ?? ''}
                                onChange={(e) =>
                                  onSetAnnotation(t.id, { goalId: e.target.value || undefined })
                                }
                              >
                                <option value="">{tr('בלי שיוך ליעד')}</option>
                                {goals.map((g) => (
                                  <option key={g.id} value={g.id}>
                                    {g.emoji} {g.name}
                                  </option>
                                ))}
                              </select>
                              {goals.length === 0 && (
                                <span className="mini-label">{tr('הגדירו יעדים בלשונית "הכנסות ויעדים"')}</span>
                              )}
                            </label>

                            <div className="tx-context">
                              {event ? (
                                <span>{trf('שייך לאירוע "{name}", ולכן לא נספר בממוצעים.', { name: event.text })}</span>
                              ) : (
                                <button
                                  className={`chip ${t.oneOff ? 'active' : ''}`}
                                  aria-pressed={!!t.oneOff}
                                  onClick={() => onSetOneOff(t.id, !t.oneOff)}
                                >
                                  {tr('קנייה חד-פעמית, לא לספור בממוצעים')}
                                </button>
                              )}
                              {!notes.readOnly && (
                                <button
                                  className="link-btn"
                                  onClick={() =>
                                    notes.onOpen(
                                      event ?? {
                                        fromMonth: t.date.slice(0, 7),
                                        toMonth: t.date.slice(0, 7),
                                        category: t.category,
                                        merchantKey: t.merchantKey,
                                      },
                                    )
                                  }
                                >
                                  {event ? tr('עריכת האירוע') : tr('חלק ממשהו גדול יותר? ספרו מה קרה')}
                                </button>
                              )}
                            </div>

                            <div className="insight">{txInsight(t, freq, cats.byId(t.category).name, cats.byId(t.category).isFallback)}</div>
                          </div>

                          <div className="tx-details-side">
                            <div className="detail-line">
                              <span>{tr('שם בית העסק')}</span>
                              <strong>
                                {t.merchant}
                                <button
                                  className="link-btn"
                                  style={{ marginInlineStart: 7 }}
                                  onClick={() => {
                                    const value = prompt(
                                      `${trf('איך קוראים ל"{name}"?', { name: t.bankName ?? t.merchant })}\n` +
          tr('השם יחליף את השם מהבנק בכל העסקאות של בית העסק.'),
                                      t.merchant,
                                    )
                                    if (value === null) return
                                    onSetMerchantRule(t.merchantKey, {
                                      alias: value.trim() || undefined,
                                    })
                                  }}
                                >{tr('✏️ שינוי')}</button>
                              </strong>
                            </div>
                            {t.bankName && (
                              <div className="detail-line">
                                <span>{tr('השם בבנק')}</span>
                                <strong>{t.bankName}</strong>
                              </div>
                            )}
                            <div className="detail-line">
                              <span>{tr('כרטיס')}</span>
                              <strong>{t.card}</strong>
                            </div>
                            <div className="detail-line">
                              <span>{tr('תאריך עסקה')}</span>
                              <strong>{shortDate(t.date)}</strong>
                            </div>
                            <div className="detail-line">
                              <span>{tr('תאריך חיוב')}</span>
                              <strong>{shortDate(t.chargeDate)}</strong>
                            </div>
                            {t.currency !== 'ILS' && (
                              <div className="detail-line">
                                <span>{tr('סכום מקורי')}</span>
                                <strong>
                                  {t.originalAmount.toLocaleString('he-IL')} {t.currency}
                                </strong>
                              </div>
                            )}
                            {t.installment && (
                              <>
                                <div className="detail-line">
                                  <span>{tr('תשלומים')}</span>
                                  <strong>
                                    {trf('{cur} מתוך {total}', {
                                      cur: t.installment.current,
                                      total: t.installment.total,
                                    })}
                                  </strong>
                                </div>
                                {(() => {
                                  if (t.installment!.current <= 1 || !earliestMonth) return null
                                  const firstMonth = addMonths(
                                    transactionMonth(t),
                                    -(t.installment!.current - 1),
                                  )
                                  if (firstMonth >= earliestMonth) return null
                                  const missing = t.installment!.current - 1
                                  return (
                                    <div className="notice warn" style={{ fontSize: 12, marginTop: 6 }}>
                                      {trf('{n} של העסקה הזו חויבו לפני {month} ולא נכללים בנתונים. ייבאו את הקבצים של אותם חודשים כדי לראות אותה במלואה.', {
                                        n: missing === 1 ? tr('תשלום קודם אחד') : trf('{n} תשלומים קודמים', { n: missing }),
                                        month: monthLabel(earliestMonth),
                                      })}
                                    </div>
                                  )
                                })()}
                              </>
                            )}
                            <div className="detail-line">
                              <span>{tr('סוג')}</span>
                              <strong>{t.kind || '—'}</strong>
                            </div>
                            <div className="detail-line">
                              <span>{tr('תדירות')}</span>
                              <strong>{tr(FREQUENCY_LABEL[freq])}</strong>
                            </div>
                            <div className="detail-line">
                              <span>{tr('מקור')}</span>
                              <strong>{t.source}</strong>
                            </div>

                            {t.manual && (
                              <div className="toolbar" style={{ marginTop: 10, marginBottom: 0 }}>
                                <button
                                  className="btn ghost sm"
                                  onClick={() => {
                                    setEditingManual(t)
                                    setFormOpen(true)
                                  }}
                                >{tr('עריכת התשלום')}</button>
                                <button
                                  className="btn danger sm"
                                  onClick={() => {
                                    if (
                                      confirm(
                                        trf('למחוק את התשלום "{name}" על {sum}?', {
        name: t.merchant,
        sum: ilsExact(t.amount),
      }),
                                      )
                                    )
                                      onDeleteManual(t.id)
                                  }}
                                >{tr('מחיקה')}</button>
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                    </tr>
                  ),
                ]
              })}
            </tbody>
          </table>
        </div>

        {rows.length === 0 && <p className="dim table-hint">{tr('לא נמצאו עסקאות מתאימות לסינון.')}</p>}
        <p className="table-hint">{tr('לחיצה על שורה פותחת אותה: אסמכתא, הערה חופשית, שיוך ליעד ופרטי החיוב המלאים. ✏️ ליד שם בית העסק משנה את השם')}{' '}<strong>{tr('בכל העסקאות שלו')}</strong>{tr(', ואילו האסמכתא וההערה שייכות')}{' '}<strong>{tr('לעסקה הבודדת')}</strong>.</p>
      </div>
    </div>
  )
}

/**
 * משפט אחד שמסביר מה מעניין בעסקה — מה שהעין הייתה צריכה לחפש לבד בשורות הפרטים.
 * הסדר הוא סדר העדיפות: כסף שעוד מחויב קודם, סיווג חסר אחריו, ורק אז הקשר כללי.
 */
function txInsight(t: Transaction, freq: Frequency, categoryName: string, isFallback?: boolean): string {
  if (t.installment && t.installment.total > t.installment.current) {
    const left = t.installment.total - t.installment.current
    return trf('תשלום {cur} מתוך {total}. עוד {sum} מחויבים ולא שולמו. מופיע גם ב״איפה לחסוך״, תחת חיובים קבועים.', {
      cur: t.installment.current,
      total: t.installment.total,
      sum: ils(left * t.amount),
    })
  }
  if (isFallback) {
    return trf('עדיין ב״{cat}״. שינוי הקטגוריה יחול על כל העסקאות של בית העסק הזה, כולל ייבוא עתידי.', {
      cat: categoryName,
    })
  }
  if (!t.bankName && t.merchant.length >= 14 && !t.manual) {
    return tr('ייתכן שזה שם מקוצר מהבנק. תנו לו שם שאתם מזהים — הוא יוחלף בכל החודשים ובכל ייבוא עתידי.')
  }
  if (t.currency !== 'ILS') {
    return trf('עסקה במטבע חוץ: {amount} {cur}, חויבה בשקלים לפי השער ביום החיוב.', {
      amount: t.originalAmount.toLocaleString('en-US'),
      cur: t.currency,
    })
  }
  if (freq !== 'monthly' && freq !== 'oneoff') {
    return trf('חיוב {freq}. במקביל לחודש זה שווה ל-{sum} — המספר שמשווים מול תקציב.', {
      freq: frequencyInText(freq),
      sum: ils(monthlyEquivalent(t.amount, freq)),
    })
  }
  return freq === 'oneoff'
    ? tr('זה לא נספר כחיוב קבוע. אם זה מנוי או חשבון שחוזר, בחרו תדירות בשורה שלמעלה.')
    : tr('חיוב קבוע, כל חודש. מופיע גם ב״איפה לחסוך״, תחת חיובים קבועים.')
}
