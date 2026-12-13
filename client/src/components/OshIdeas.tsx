import { useState } from 'react'
import type { AppState, CategoryId, OshIdea } from '../types'
import { todayIso } from '../lib/coverage'
import { ils, shortDate } from '../lib/format'
import { tr, trf } from '../lib/i18n'
import { findCategory } from '../lib/proposals'
import type { SavingsReport } from '../lib/savings'
import { isPending, type Osh } from '../lib/useOsh'

interface Props {
  osh: Osh
  state: AppState
  report: SavingsReport
  isOwner: boolean
  readOnly: boolean
  onSetBudget: (category: CategoryId, limit: number) => void
  onAskOsh: (text: string) => void
}

/** סכום עגול, כמו שאנשים קובעים תקציב */
const round = (n: number) => Math.round(n / 50) * 50

/**
 * ההצעות שביקשתם מ-Osh.
 *
 * הן מוצגות לחוד מההצעות המחושבות, והסכומים שלהן לא נכנסים לסך שלמעלה: Osh יכול
 * להציע לצמצם קטגוריה שהחישוב כבר ספר בה, ואותו שקל היה נספר פעמיים.
 */
export default function OshIdeas({ osh, state, report, isOwner, readOnly, onSetBudget, onAskOsh }: Props) {
  const { latest, done } = osh.snapshot?.savings ?? { latest: null, done: null }
  if (!latest) return null
  const ideas = done?.data?.ideas ?? []

  return (
    <>
      <div className="card-head">
        <div>
          <div className="card-title">{tr('הצעות של Osh')}</div>
          <div className="card-sub">
            {done?.finishedAt &&
              trf('מ-{date}, בעלות של ${cost}. ', {
                date: shortDate(todayIso(new Date(done.finishedAt))),
                cost: (done.costUsd ?? 0).toFixed(2),
              })}
            {tr('הסכומים מחושבים מהנתונים שלכם, ולא נכנסים לסך שלמעלה.')}
          </div>
        </div>
      </div>

      {isPending(latest) && (
        <div className="osh-thinking" role="status">
          <span className="osh-dots" aria-hidden>
            <i />
            <i />
            <i />
          </span>
          {latest.status === 'waiting' && !osh.alive
            ? tr('הבקשה נשלחה. Osh לא מחובר כרגע, והוא יענה כשיחזור.')
            : tr('Osh קורא את הנתונים ומחפש מה עוד אפשר…')}
          {latest.status === 'waiting' && isOwner && (
            <button className="link-btn" disabled={osh.busy} onClick={() => void osh.cancel(latest.id)}>
              {tr('ביטול')}
            </button>
          )}
        </div>
      )}
      {latest.status === 'error' && (
        <div className="notice warn">{latest.error ? tr(latest.error) : tr('לא הגיעה תשובה. אפשר לשלוח שוב')}</div>
      )}

      {ideas.length > 0 ? (
        <ol className={`osh-ideas ${isPending(latest) ? 'stale' : ''}`}>
          {ideas.map((idea, i) => (
            <Idea key={`${done?.id}:${i}`} idea={idea} state={state} report={report} isOwner={isOwner} readOnly={readOnly} onSetBudget={onSetBudget} onAskOsh={onAskOsh} />
          ))}
        </ol>
      ) : (
        done && !isPending(latest) && <p className="dim">{tr('Osh לא מצא משהו חדש להציע.')}</p>
      )}
    </>
  )
}

function Idea({ idea, state, report, isOwner, readOnly, onSetBudget, onAskOsh }: Omit<Props, 'osh'> & { idea: OshIdea }) {
  const id = findCategory(idea.category, state)
  const category = state.categories.find((c) => c.id === id)
  // על כסף שלא ידוע על מה הוא יצא אין סכום לחיסכון, גם כשהמודל נותן אחוז
  const average = category && !category.isFallback ? (report.averages[category.id] ?? 0) : 0
  const saving = idea.percent ? (average * idea.percent) / 100 : 0
  const target = round(average - saving)
  const limit = state.budgets.find((b) => b.category === category?.id)?.limit ?? 0
  /** התקציב שהיה לפני הלחיצה כאן, כדי לחזור אליו בלי לזכור אותו. 0 הוא "לא היה" */
  const [before, setBefore] = useState<number | null>(null)

  return (
    <li>
      <div className="osh-idea-text">
        <b dir="auto">{idea.title}</b>
        <p dir="auto">{idea.detail}</p>
        <div className="idea-foot">
          {category && saving >= 10 && target > 0 && !readOnly &&
            (limit && limit <= target ? (
              <>
                <span className="dim">{trf('כבר קבעתם תקציב של {sum}', { sum: ils(limit) })}</span>
                {before !== null && limit === target && (
                  <button
                    className="link-btn"
                    onClick={() => {
                      onSetBudget(category.id, before)
                      setBefore(null)
                    }}
                  >
                    {before ? trf('חזרה ל-{sum}', { sum: ils(before) }) : tr('ביטול')}
                  </button>
                )}
              </>
            ) : (
              <button
                className="link-btn"
                onClick={() => {
                  setBefore(limit)
                  onSetBudget(category.id, target)
                }}
              >
                {limit
                  ? trf('לקבוע תקציב של {sum} במקום {old}', { sum: ils(target), old: ils(limit) })
                  : trf('לקבוע תקציב של {sum}', { sum: ils(target) })}
              </button>
            ))}
          {isOwner && (
            <button className="link-btn" onClick={() => onAskOsh(trf('לגבי ההצעה "{title}": ', { title: idea.title }))}>
              {tr('לדבר על זה')}
            </button>
          )}
        </div>
      </div>
      {category && saving >= 10 && (
        <div className="osh-idea-sum">
          <b>{ils(saving)}</b>
          <small>{trf('בחודש, {percent}% מתוך {category}', { percent: idea.percent ?? 0, category: `${category.emoji} ${category.name}` })}</small>
        </div>
      )}
    </li>
  )
}
