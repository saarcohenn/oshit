import { useMemo } from 'react'
import type { Budget, CategoryId, Transaction } from '../types'
import { NECESSITY_LABEL } from '../lib/categories'
import { useCategories } from '../lib/categoryContext'
import { availableMonths, summarize, transactionMonth } from '../lib/analytics'
import { budgetsForCategories } from '../lib/budgets'
import { splitEvents } from '../lib/contextNotes'
import { settledMonths } from '../lib/coverage'
import { ils, monthLabel, pct, plural } from '../lib/format'
import { tr, trf } from '../lib/i18n'
import type { NoteTools } from './ContextNotes'

interface Props {
  transactions: Transaction[]
  month: string
  /** כל התקציבים השמורים — ייתכן שגם של קטגוריות שכבר נמחקו */
  budgets: Budget[]
  notes: NoteTools
  onSetBudget: (category: CategoryId, limit: number) => void
}

/**
 * ממוצע ההוצאה בקטגוריה — בסיס טוב לקביעת תקציב.
 * חודשים חלקיים ואירועים חד-פעמיים נשמטים: ספה אחת הייתה קובעת תקציב קניות לשנה.
 */
function averages(transactions: Transaction[], everyday: Transaction[]): Map<CategoryId, number> {
  const settled = settledMonths(transactions)
  const months = settled.length ? settled : availableMonths(transactions)
  const result = new Map<CategoryId, number>()
  if (!months.length) return result
  for (const m of months) {
    for (const c of summarize(everyday, m).byCategory) {
      result.set(c.category, (result.get(c.category) ?? 0) + c.total)
    }
  }
  for (const [k, v] of result) result.set(k, v / months.length)
  return result
}

export default function BudgetsPanel({ transactions, month, budgets: saved, notes, onSetBudget }: Props) {
  const cats = useCategories()
  const summary = useMemo(() => summarize(transactions, month), [transactions, month])
  const { everyday, events } = useMemo(() => splitEvents(transactions, notes.notes), [transactions, notes.notes])
  const avg = useMemo(() => averages(transactions, everyday), [transactions, everyday])

  /** כמה מההוצאה החודש בקטגוריה הוא אירוע. חריגה בגלל ספה היא לא חריגה של הרגלים */
  const oneOff = new Map<CategoryId, number>()
  for (const t of events.flatMap((e) => e.transactions)) {
    if (transactionMonth(t) === month) oneOff.set(t.category, (oneOff.get(t.category) ?? 0) + t.amount)
  }

  /*
   * רק תקציבים של קטגוריות שמוצגות בטבלה. לתקציב של קטגוריה שנמחקה אין
   * שורה, ולכן הוא לא נכנס לסכום, לספירה, לניצול או לחריגות — אחרת הכרטיסים
   * מראים מספר שאי אפשר להגיע אליו מהשורות.
   */
  const budgets = budgetsForCategories(saved, cats.list)

  const spent = new Map(summary.byCategory.map((c) => [c.category, c.total]))
  const budgetMap = new Map(budgets.map((b) => [b.category, b.limit]))

  const totalBudget = budgets.reduce((s, b) => s + b.limit, 0)
  const budgetedSpend = budgets.reduce((s, b) => s + (spent.get(b.category) ?? 0), 0)
  const over = budgets.filter((b) => (spent.get(b.category) ?? 0) > b.limit)

  /**
   * ממלא תקציב לכל קטגוריה פעילה לפי הממוצע בפועל, מעוגל ל-50 ₪.
   * עובר על הקטגוריות שבטבלה ולא על הממוצעים: עסקאות שעדיין מצביעות על
   * קטגוריה שנמחקה היו יוצרות לה תקציב יתום מחדש.
   */
  function suggestAll() {
    for (const cat of cats.list) {
      const value = avg.get(cat.id) ?? 0
      if (value < 50) continue
      onSetBudget(cat.id, Math.round(value / 50) * 50)
    }
  }

  /*
   * כל הקטגוריות מוצגות, ולא רק אלה שכבר הוצא בהן.
   * קודם אפשר היה לקבוע תקציב רק לקטגוריה עם היסטוריה, ולכן לא הייתה
   * דרך לתקצב מראש משהו שטרם הוצא בו — וזה בדיוק מה שתקציב אמור לעשות.
   */
  const active = cats.list

  return (
    <div className="grid">
      <div className="page-head">
        <div>
          <h1 className="page-title">{tr('תקציבים')}</h1>
          <div className="page-sub">
            {monthLabel(month)} · {plural(budgets.length, 'קטגוריה מתוקצבת', 'קטגוריות מתוקצבות')}
          </div>
        </div>
      </div>

      <div className="kpis three">
        <div className="card">
          <div className="stat-label">{tr('סך התקציב שהוגדר')}</div>
          <div className="stat-value">{totalBudget ? ils(totalBudget) : '—'}</div>
          <div className="stat-note">{plural(budgets.length, 'קטגוריה מתוקצבת', 'קטגוריות מתוקצבות')}</div>
        </div>
        <div className="card">
          <div className="stat-label">{tr('נוצל מתוך התקציב')}</div>
          <div
            className="stat-value tinted"
            style={{ color: budgetedSpend > totalBudget ? 'var(--danger)' : 'var(--ok)' }}
          >
            {totalBudget ? `${pct(budgetedSpend, totalBudget)}%` : '—'}
          </div>
          <div className="stat-note">{trf('{part} מתוך {whole}', { part: ils(budgetedSpend), whole: ils(totalBudget) })}</div>
        </div>
        <div className="card">
          <div className="stat-label">{tr('חריגות')}</div>
          <div className="stat-value tinted" style={{ color: over.length ? 'var(--danger)' : 'var(--ok)' }}>
            {over.length}
          </div>
          <div className="stat-note">
            {over.length
              ? over.map((b) => `${cats.byId(b.category).emoji} ${cats.byId(b.category).name}`).join(', ')
              : tr('הכול בתוך התקציב')}
          </div>
        </div>
      </div>

      <div className="card flush">
        <div className="toolbar card-pad">
          <div>
            <div className="card-title">{trf('תקציב חודשי, {month}', { month: monthLabel(month) })}</div>
            <div className="card-sub" style={{ marginBottom: 0 }}>{tr('קבעו תקרה לכל קטגוריה. הפס מראה כמה כבר נוצל בחודש הנבחר. הממוצע מחושב מהחודשים המלאים, בלי קניות חד-פעמיות ואירועים.')}</div>
          </div>
          <button className="btn ghost spacer" onClick={suggestAll}>{tr('✨ הצעה לפי הממוצע שלכם')}</button>
        </div>

        <div className="table-wrap">
          <table className="packed budgets responsive">
            <thead>
              <tr>
                <th>{tr('קטגוריה')}</th>
                <th>{tr('נחיצות')}</th>
                <th className="num">{tr('ממוצע חודשי')}</th>
                <th className="num">{tr('הוצאה בפועל')}</th>
                <th style={{ minWidth: 150 }}>{tr('ניצול')}</th>
                <th className="num">{tr('תקציב')}</th>
                <th className="num">{tr('נשאר')}</th>
              </tr>
            </thead>
            <tbody>
              {active.map((cat) => {
                const used = spent.get(cat.id) ?? 0
                const limit = budgetMap.get(cat.id) ?? 0
                const ratio = limit ? used / limit : 0
                const remaining = limit - used
                // מעל התקרה אדום, קרוב אליה צהוב; אחרת צבע הקטגוריה — כך הפס מזוהה גם בלי לקרוא
                const barColor =
                  ratio > 1 ? 'var(--danger-fill)' : ratio > 0.85 ? 'var(--viz-semi)' : cat.color

                return (
                  <tr key={cat.id} className={limit ? undefined : 'unset'}>
                    <td className="budget-name" data-label={tr('קטגוריה')}>
                      <span aria-hidden>{cat.emoji}</span> {cat.name}
                    </td>
                    <td className="budget-need" data-label={tr('נחיצות')}>
                      <span className={`pill ${cat.necessity}`}>{tr(NECESSITY_LABEL[cat.necessity])}</span>
                    </td>
                    <td className="num dim budget-average" data-label={tr('ממוצע חודשי')}>{avg.has(cat.id) ? ils(avg.get(cat.id)!) : '—'}</td>
                    <td className="num strong budget-spent" data-label={tr('הוצאה בפועל')}>
                      <span>
                        {used ? ils(used) : '—'}
                        {oneOff.has(cat.id) && (
                          <div className="mini-label">{trf('מתוכם {sum} חד-פעמי', { sum: ils(oneOff.get(cat.id)!) })}</div>
                        )}
                      </span>
                    </td>
                    <td className="budget-used" data-label={tr('ניצול')}>
                      {limit ? (
                        <>
                          <div className="bar">
                            <span
                              style={{ width: `${Math.min(100, ratio * 100)}%`, background: barColor }}
                            />
                          </div>
                          <div className="mini-label" style={{ color: ratio > 1 ? 'var(--danger)' : undefined, fontWeight: 500 }}>
                            {trf('{p}% מהתקציב', { p: Math.round(ratio * 100) })}
                          </div>
                        </>
                      ) : (
                        <span className="dim">{tr('לא הוגדר')}</span>
                      )}
                    </td>
                    <td className="num budget-limit" data-label={tr('תקציב')}>
                      <input
                        type="number"
                        min={0}
                        step={50}
                        style={{ width: 96 }}
                        value={limit || ''}
                        placeholder="—"
                        aria-label={trf('תקציב חודשי ל{name}', { name: cat.name })}
                        onChange={(e) => onSetBudget(cat.id, Number(e.target.value) || 0)}
                      />
                    </td>
                    <td className="num strong budget-left" data-label={tr('נשאר')} style={{ color: limit && remaining < 0 ? 'var(--danger)' : undefined }}>
                      {limit ? ils(remaining) : '—'}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
